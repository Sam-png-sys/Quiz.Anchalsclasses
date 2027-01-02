"""Recorded lecture APIs and Vimeo playback integration."""
import re
from datetime import datetime
from typing import Literal

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.config.database import lecture_collection, lecture_progress_collection, course_collection, users_collection
from app.dependencies.auth_dependency import admin_only, get_current_user

router = APIRouter(tags=["Recorded Lectures"])


class LectureInput(BaseModel):
    title: str = Field(min_length=1, max_length=180)
    description: str = Field(default="", max_length=5000)
    access_mode: Literal["selected_students", "all_students"] = "selected_students"
    allowed_student_ids: list[str] = Field(default_factory=list)
    course_id: str = Field(min_length=1)
    course_title: str = Field(min_length=1)
    subject_id: str = Field(min_length=1)
    subject_name: str = Field(min_length=1)
    chapter_id: str = Field(default="")
    chapter_name: str = Field(default="")
    thumbnail_url: str | None = None
    video_id: str = Field(min_length=1)
    vimeo_hash: str = ""
    duration: int | None = Field(default=None, ge=0)
    is_published: bool = False


class ProgressInput(BaseModel):
    last_position: int = Field(ge=0)
    completed: bool = False


def valid_id(value: str):
    if not ObjectId.is_valid(value):
        raise HTTPException(400, "Invalid lecture id")
    return ObjectId(value)


def serialize(doc):
    doc["_id"] = str(doc["_id"])
    for key in ("created_at", "updated_at"):
        if doc.get(key):
            doc[key] = doc[key].isoformat()
    return doc


def student_lecture_filter(user=None):
    query = {"is_published": True}
    if not user or user.get("role") != "student":
        return query
    user_id = user.get("user_id")
    student = users_collection.find_one({"_id": ObjectId(user_id)}) if ObjectId.is_valid(user_id or "") else None
    allowed_courses = (student or {}).get("allowedCourses", [])
    allowed = list(course_collection.find({"title": {"$in": allowed_courses}}, {"_id": 1}))
    course_ids = [str(item["_id"]) for item in allowed]
    legacy_subject_ids = [
        {"subject_id": {"$regex": f"^{course_id}:"}}
        for course_id in course_ids
    ]
    course_conditions = [{"course_id": {"$in": course_ids}}, {"course_title": {"$in": allowed_courses}}]
    course_conditions.extend(legacy_subject_ids)
    legacy_access = {"access_mode": {"$exists": False}}
    if allowed_courses:
        legacy_access["$or"] = course_conditions
    return {"$and": [query, {"$or": [
        {"access_mode": "selected_students", "allowed_student_ids": user_id},
        {"access_mode": "all_students"},
        legacy_access,
    ]}]}


def normalize_vimeo_id(value: str):
    value = value.strip()
    match = re.search(r"(?:vimeo\.com/(?:video/)?|player\.vimeo\.com/video/)?(\d+)(?:/([A-Za-z0-9]+))?(?:\?h=([A-Za-z0-9]+))?", value)
    if not match:
        raise HTTPException(400, "Enter a valid Vimeo video ID or Vimeo URL")
    return match.group(1), match.group(3) or match.group(2)


def validate_catalog_selection(data: LectureInput):
    if data.access_mode == "selected_students" and not data.allowed_student_ids:
        raise HTTPException(400, "Choose at least one student or allow all students")
    if data.allowed_student_ids:
        student_ids = [ObjectId(value) for value in data.allowed_student_ids if ObjectId.is_valid(value)]
        if len(student_ids) != len(data.allowed_student_ids) or users_collection.count_documents({"_id": {"$in": student_ids}, "role": "student"}) != len(student_ids):
            raise HTTPException(400, "Choose valid student accounts")
    subject = next((item for item in lecture_catalog({}) if item["id"] == data.subject_id), None)
    if not subject or data.subject_name != subject["name"]:
        raise HTTPException(400, "Choose a subject from the course catalog")
    if subject["course_id"] != data.course_id or subject["course"] != data.course_title:
        raise HTTPException(400, "Choose a subject from the selected course")
    chapter = next((item for item in subject["chapters"] if item["id"] == data.chapter_id), None) if data.chapter_id else None
    if data.chapter_id and (not chapter or data.chapter_name != chapter["name"]):
        raise HTTPException(400, "Choose a chapter from the subject catalog")


@router.get("/lectures/subjects")
def lecture_subjects(user=Depends(get_current_user)):
    rows = lecture_collection.find(student_lecture_filter(user), {"course_id": 1, "course_title": 1, "subject_id": 1, "thumbnail_url": 1})
    grouped = {}
    for row in rows:
        course_id = row.get("course_id") or str(row.get("subject_id", "")).split(":", 1)[0]
        if not course_id:
            continue
        course = course_collection.find_one({"_id": ObjectId(course_id)}) if ObjectId.is_valid(course_id) else None
        title = row.get("course_title") or (course or {}).get("title") or "Course"
        group = grouped.setdefault(course_id, {"id": course_id, "name": title, "lecture_count": 0, "thumbnail_url": row.get("thumbnail_url")})
        group["lecture_count"] += 1
        if not group.get("thumbnail_url") and row.get("thumbnail_url"):
            group["thumbnail_url"] = row["thumbnail_url"]
    return sorted(grouped.values(), key=lambda item: item["name"].lower())


@router.get("/lectures")
def list_lectures(course_id: str | None = None, subject_id: str | None = None, user=Depends(get_current_user)):
    query = student_lecture_filter(user)
    if course_id:
        query.setdefault("$and", []).append({"$or": [{"course_id": course_id}, {"subject_id": {"$regex": f"^{course_id}:"}}]})
    if subject_id:
        query["subject_id"] = subject_id
    return [serialize(item) for item in lecture_collection.find(query).sort([("subject_name", 1), ("chapter_name", 1), ("created_at", -1)])]


@router.get("/lectures/{lecture_id}")
def get_lecture(lecture_id: str, user=Depends(get_current_user)):
    doc = lecture_collection.find_one({"_id": valid_id(lecture_id), **student_lecture_filter(user)})
    if not doc:
        raise HTTPException(404, "Lecture not found")
    video_id, privacy_hash = normalize_vimeo_id(doc["video_id"])
    privacy_hash = privacy_hash or doc.get("vimeo_hash") or ""
    result = serialize(doc)
    result["video_provider"] = "vimeo"
    result["embed_url"] = f"https://player.vimeo.com/video/{video_id}" + (f"?h={privacy_hash}" if privacy_hash else "")
    result["playback_url"] = result["embed_url"]
    result["processing_status"] = "ready"
    return result


@router.post("/lectures/{lecture_id}/progress")
def save_progress(lecture_id: str, data: ProgressInput, user=Depends(get_current_user)):
    doc_id = valid_id(lecture_id)
    if not lecture_collection.find_one({"_id": doc_id, **student_lecture_filter(user)}):
        raise HTTPException(404, "Lecture not found")
    student_id = user.get("user_id")
    if not student_id:
        raise HTTPException(401, "Invalid token")
    update = {"last_position": data.last_position, "completed": data.completed, "updated_at": datetime.utcnow()}
    lecture_progress_collection.update_one({"student_id": student_id, "lecture_id": str(doc_id)}, {"$set": update, "$setOnInsert": {"student_id": student_id, "lecture_id": str(doc_id)}}, upsert=True)
    return {"message": "Progress saved"}


@router.get("/lectures/{lecture_id}/progress")
def get_progress(lecture_id: str, user=Depends(get_current_user)):
    doc_id = valid_id(lecture_id)
    if not lecture_collection.find_one({"_id": doc_id, **student_lecture_filter(user)}):
        raise HTTPException(404, "Lecture not found")
    progress = lecture_progress_collection.find_one({"student_id": user.get("user_id"), "lecture_id": str(doc_id)}, {"_id": 0})
    return progress or {"last_position": 0, "completed": False}


@router.get("/admin/lectures")
def admin_lectures(user=Depends(admin_only)):
    return [serialize(item) for item in lecture_collection.find().sort("updated_at", -1)]


@router.get("/admin/lecture-catalog")
def lecture_catalog(user=Depends(admin_only)):
    courses = list(course_collection.find({}, {"title": 1, "subjects": 1}))
    catalog = []
    for course in courses:
        for index, subject in enumerate(course.get("subjects", [])):
            name = subject.get("name", "") if isinstance(subject, dict) else str(subject)
            if name:
                sid = f"{course['_id']}:{index}"
                subs = subject.get("subSubjects", []) if isinstance(subject, dict) else []
                catalog.append({"id": sid, "name": name, "course_id": str(course["_id"]), "course": course.get("title", ""), "chapters": [{"id": str(ch), "name": str(ch)} for ch in subs]})
    return catalog


@router.post("/admin/lectures")
def create_lecture(data: LectureInput, user=Depends(admin_only)):
    validate_catalog_selection(data)
    video_id, privacy_hash = normalize_vimeo_id(data.video_id)
    privacy_hash = privacy_hash or data.vimeo_hash
    now = datetime.utcnow()
    doc = {**data.model_dump(), "video_id": video_id, "vimeo_hash": privacy_hash or "", "duration": data.duration, "video_provider": "vimeo", "created_at": now, "updated_at": now, "created_by": user.get("user_id")}
    result = lecture_collection.insert_one(doc)
    return {"lecture_id": str(result.inserted_id)}


@router.put("/admin/lectures/{lecture_id}")
def update_lecture(lecture_id: str, data: LectureInput, user=Depends(admin_only)):
    doc_id = valid_id(lecture_id)
    current = lecture_collection.find_one({"_id": doc_id})
    if not current:
        raise HTTPException(404, "Lecture not found")
    validate_catalog_selection(data)
    video_id, privacy_hash = normalize_vimeo_id(data.video_id)
    privacy_hash = privacy_hash or data.vimeo_hash
    lecture_collection.update_one({"_id": doc_id}, {"$set": {**data.model_dump(), "video_provider": "vimeo", "video_id": video_id, "vimeo_hash": privacy_hash or "", "duration": data.duration, "updated_at": datetime.utcnow()}})
    return {"message": "Lecture updated"}


@router.post("/admin/lectures/{lecture_id}/publish")
def publish_lecture(lecture_id: str, data: dict, user=Depends(admin_only)):
    result = lecture_collection.update_one({"_id": valid_id(lecture_id)}, {"$set": {"is_published": bool(data.get("is_published")), "updated_at": datetime.utcnow()}})
    if not result.matched_count:
        raise HTTPException(404, "Lecture not found")
    return {"message": "Publication status updated"}


@router.delete("/admin/lectures/{lecture_id}")
def delete_lecture(lecture_id: str, user=Depends(admin_only)):
    doc_id = valid_id(lecture_id)
    lecture = lecture_collection.find_one({"_id": doc_id})
    if not lecture:
        raise HTTPException(404, "Lecture not found")
    lecture_collection.delete_one({"_id": doc_id})
    lecture_progress_collection.delete_many({"lecture_id": str(doc_id)})
    return {"message": "Lecture deleted", "video_id": lecture.get("video_id")}
