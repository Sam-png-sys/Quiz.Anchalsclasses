import { useEffect, useMemo, useState } from "react";
import { Film, Plus, Search, Trash2, Upload, Users, X } from "lucide-react";
import toast from "react-hot-toast";
import AdminShell from "../components/AdminShell";
import { apiRequest } from "../utils/api";

const empty = { title: "", description: "", access_mode: "all_students", allowed_student_ids: [], course_id: "", course_title: "", subject_id: "", subject_name: "", chapter_id: "", chapter_name: "", thumbnail_url: "", video_id: "", video_provider: "vimeo", vimeo_hash: "", duration: "", is_published: true };

function xhrRequest(url, method, headers = {}, body = null, onProgress = null) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest(); xhr.open(method, url); Object.entries(headers).forEach(([key, value]) => xhr.setRequestHeader(key, value));
    if (onProgress) xhr.upload.onprogress = onProgress;
    xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve(xhr) : reject(new Error(`Upload request failed (${xhr.status})`));
    xhr.onerror = () => reject(new Error("Network interruption during upload")); xhr.send(body);
  });
}

async function uploadTus(file, url, setProgress) {
  const chunkSize = 50 * 1024 * 1024; let offset = 0;
  while (offset < file.size) {
    const end = Math.min(offset + chunkSize, file.size); let attempt = 0;
    while (true) {
      try {
        await xhrRequest(url, "PATCH", { "Tus-Resumable": "1.0.0", "Upload-Offset": String(offset), "Content-Type": "application/offset+octet-stream" }, file.slice(offset, end), (event) => {
          if (event.lengthComputable) setProgress(Math.round((offset + event.loaded) / file.size * 100));
        });
        offset = end; break;
      } catch (error) {
        attempt += 1; if (attempt > 4) throw error;
        await new Promise((resolve) => setTimeout(resolve, Math.min(attempt * 1500, 6000)));
        const response = await xhrRequest(url, "HEAD", { "Tus-Resumable": "1.0.0" });
        const current = Number(response.getResponseHeader("Upload-Offset"));
        if (!Number.isFinite(current) || current < 0 || current > file.size) throw new Error("Could not resume video upload");
        offset = current;
        if (offset >= end) break;
      }
    }
  }
  setProgress(100);
}

export default function LectureManagement() {
  const [items, setItems] = useState([]);
  const [catalog, setCatalog] = useState([]);
  const [students, setStudents] = useState([]);
  const [form, setForm] = useState(empty);
  const [editing, setEditing] = useState(null);
  const [video, setVideo] = useState(null);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [studentSearch, setStudentSearch] = useState("");
  const refresh = async () => { const [list, subjects, studentList] = await Promise.all([apiRequest("/admin/lectures"), apiRequest("/admin/lecture-catalog"), apiRequest("/admin/students")]); setItems(list); setCatalog(subjects); setStudents(studentList); };
  useEffect(() => { refresh().catch((e) => toast.error(e.message)); }, []);
  const courses = useMemo(() => [...new Map(catalog.map((s) => [s.course_id, { id: s.course_id, title: s.course }])).values()], [catalog]);
  const selectedCourseSubjects = catalog.filter((s) => s.course_id === form.course_id);
  const selectedSubject = selectedCourseSubjects.find((s) => s.id === form.subject_id);
  const filteredStudents = students.filter((student) => `${student.name || ""} ${student.email || ""}`.toLowerCase().includes(studentSearch.toLowerCase()));
  const filtered = useMemo(() => items.filter((x) => `${x.title} ${x.subject_name} ${x.chapter_name}`.toLowerCase().includes(search.toLowerCase())), [items, search]);
  const set = (key, value) => setForm((old) => ({ ...old, [key]: value }));
  const toggleStudent = (id) => set("allowed_student_ids", form.allowed_student_ids.includes(id) ? form.allowed_student_ids.filter((value) => value !== id) : [...form.allowed_student_ids, id]);
  const reset = () => { setForm(empty); setEditing(null); setVideo(null); };

  const uploadVideo = async (file) => {
    if (!file) return;
    if (!file.type.startsWith("video/") || file.size > 30 * 1024 ** 3) { toast.error("Choose a supported video under 30 GB"); return; }
    setBusy(true); setProgress(0);
    try {
      const target = await apiRequest("/admin/lectures/upload", "POST", { filename: file.name, content_type: file.type, file_size: file.size });
      if (target.upload_protocol === "tus") await uploadTus(file, target.upload_url, setProgress);
      else {
        const body = new FormData(); body.append("file", file);
        await xhrRequest(target.upload_url, "POST", {}, body, (event) => { if (event.lengthComputable) setProgress(Math.round(event.loaded / event.total * 100)); });
      }
      set("video_id", target.video_id); setVideo(file); toast.success("Video uploaded to Stream");
    } catch (error) { toast.error(error.message); }
    finally { setBusy(false); }
  };

  const save = async (event) => {
    event.preventDefault();
    if (!form.video_id.trim()) { toast.error(form.video_provider === "vimeo" ? "Enter a Vimeo video ID" : "Upload a video before saving"); return; }
    if (form.access_mode === "selected_students" && !form.allowed_student_ids.length) { toast.error("Choose at least one student who can watch this lecture"); return; }
    setBusy(true);
    try { const payload = { ...form, duration: form.duration ? Number(form.duration) : null };
      if (editing) await apiRequest(`/admin/lectures/${editing}`, "PUT", payload); else await apiRequest("/admin/lectures", "POST", payload);
      toast.success(editing ? "Lecture updated" : "Lecture created"); reset(); await refresh();
    } catch (error) { toast.error(error.message); } finally { setBusy(false); }
  };
  const edit = (item) => { const catalogItem = catalog.find((entry) => entry.id === item.subject_id); setEditing(item._id); setForm({ ...empty, ...item, course_id: item.course_id || catalogItem?.course_id || "", course_title: item.course_title || catalogItem?.course || "", duration: item.duration || "" }); setVideo(null); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const publish = async (item) => { try { await apiRequest(`/admin/lectures/${item._id}/publish`, "POST", { is_published: !item.is_published }); await refresh(); } catch (e) { toast.error(e.message); } };
  const remove = async (item) => { if (!window.confirm(`Delete “${item.title}”?`)) return; try { await apiRequest(`/admin/lectures/${item._id}`, "DELETE"); await refresh(); toast.success("Lecture deleted"); } catch (e) { toast.error(e.message); } };

  return <AdminShell><main className="max-w-6xl mx-auto p-4 md:p-8 space-y-6 text-white">
    <header><div className="flex items-center gap-3"><Film className="text-indigo-400"/><div><h1 className="text-2xl font-bold">Lecture Management</h1><p className="text-slate-400 text-sm">Add a video to a course, then control which students can watch through student course access.</p></div></div></header>
    <form onSubmit={save} className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 md:p-6 space-y-4">
      <div className="flex justify-between"><h2 className="font-semibold">{editing ? "Edit lecture" : "Create lecture"}</h2>{editing && <button type="button" onClick={reset} className="text-slate-400"><X size={18}/></button>}</div>
      <div className="grid md:grid-cols-2 gap-3">
        <input required value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="Lecture title" className="field" />
        <select required value={form.course_id} onChange={(e) => { const course = courses.find((x) => x.id === e.target.value); setForm((old) => ({ ...old, course_id: course?.id || "", course_title: course?.title || "", subject_id: "", subject_name: "", chapter_id: "", chapter_name: "" })); }} className="field"><option value="">Select course</option>{courses.map((course) => <option key={course.id} value={course.id}>{course.title}</option>)}</select>
        <select required disabled={!form.course_id} value={form.subject_id} onChange={(e) => { const subject = selectedCourseSubjects.find((s) => s.id === e.target.value); setForm((old) => ({ ...old, subject_id: subject?.id || "", subject_name: subject?.name || "", chapter_id: "", chapter_name: "" })); }} className="field disabled:opacity-50"><option value="">Select subject</option>{selectedCourseSubjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        <select disabled={!selectedSubject} value={form.chapter_id} onChange={(e) => { const chapter = selectedSubject?.chapters.find((x) => x.id === e.target.value); setForm((old) => ({ ...old, chapter_id: chapter?.id || "", chapter_name: chapter?.name || "" })); }} className="field disabled:opacity-50"><option value="">No chapter / topic</option>{selectedSubject?.chapters.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <input type="number" min="0" value={form.duration} onChange={(e) => set("duration", e.target.value)} placeholder="Duration in seconds" className="field" />
      </div>
      <textarea value={form.description} onChange={(e) => set("description", e.target.value)} placeholder="Description" rows="3" className="field w-full" />
      <section className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-2"><Users size={17} className="text-indigo-300"/><div><h3 className="text-sm font-semibold">Who can watch?</h3><p className="text-xs text-slate-500">New lectures are private to selected students by default.</p></div></div><span className="text-xs text-slate-400">{form.access_mode === "all_students" ? "All students" : `${form.allowed_student_ids.length} selected`}</span></div>
        <select value={form.access_mode} onChange={(e) => set("access_mode", e.target.value)} className="field w-full"><option value="all_students">All students</option><option value="selected_students">Selected students only</option></select>
        {form.access_mode === "selected_students" && <><input value={studentSearch} onChange={(e) => setStudentSearch(e.target.value)} placeholder="Find a student by name or email" className="field w-full"/><div className="max-h-48 overflow-y-auto space-y-1 rounded-lg border border-slate-800 p-2">{filteredStudents.map((student) => { const id = student._id || student.id; const checked = form.allowed_student_ids.includes(id); return <label key={id} className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 hover:bg-white/5"><input type="checkbox" checked={checked} onChange={() => toggleStudent(id)} className="accent-indigo-500"/><span className="min-w-0"><span className="block truncate text-sm text-slate-200">{student.name || "Student"}</span><span className="block truncate text-xs text-slate-500">{student.email}</span></span></label>; })}{!filteredStudents.length && <p className="p-3 text-center text-xs text-slate-500">No students found.</p>}</div></>}
      </section>
      <div className="grid sm:grid-cols-2 gap-3">
        <div className="flex gap-2"><input value={form.thumbnail_url} onChange={(e) => set("thumbnail_url", e.target.value)} placeholder="Thumbnail URL (optional)" className="field flex-1"/><label className="cursor-pointer rounded-xl border border-slate-700 px-3 py-2 text-sm">Image<input hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={async (e) => { const file = e.target.files?.[0]; if (!file) return; const body = new FormData(); body.append("file", file); try { const token = localStorage.getItem("token"); const response = await fetch(`${import.meta.env.VITE_API_URL || "/api"}/admin/upload-question-image`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body }); const result = await response.json(); if (!response.ok) throw new Error(result.detail || "Image upload failed"); set("thumbnail_url", result.url); } catch (error) { toast.error(error.message); } }}/></label></div>
        <select value={form.video_provider} onChange={(e) => { set("video_provider", e.target.value); set("video_id", ""); setVideo(null); }} className="field"><option value="vimeo">Vimeo</option><option value="cloudflare_stream">Cloudflare Stream upload</option></select>
        {form.video_provider === "vimeo" ? <input required value={form.video_id} onChange={(e) => set("video_id", e.target.value)} placeholder="Vimeo video ID or URL" className="field"/> : <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-slate-700 px-4 py-3 text-sm text-slate-300"><Upload size={16}/><span>{video?.name || (form.video_id ? "Video uploaded · select to replace" : "Choose recorded video")}</span><input hidden type="file" accept="video/mp4,video/quicktime,video/webm,video/x-matroska" onChange={(e) => uploadVideo(e.target.files?.[0])}/></label>}
      </div>
      {busy && progress > 0 && <div className="h-2 rounded-full bg-slate-800"><div className="h-2 rounded-full bg-indigo-500 transition-all" style={{ width: `${progress}%` }}/></div>}
      {form.video_id && <p className="text-xs text-emerald-400">{form.video_provider === "vimeo" ? "Vimeo ID / URL" : "Stream video ID"}: {form.video_id}</p>}
      <label className="flex items-center gap-2 text-sm text-slate-300"><input type="checkbox" checked={form.is_published} onChange={(e) => set("is_published", e.target.checked)}/> Publish now <span className="text-slate-500">(visible to students who have access to this course)</span></label>
      <button disabled={busy} className="rounded-xl bg-indigo-600 px-5 py-2.5 font-semibold disabled:opacity-50">{busy ? "Working…" : editing ? "Save changes" : "Create lecture"}</button>
    </form>
    <section className="rounded-2xl border border-slate-800 bg-slate-900/50 overflow-hidden"><div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 p-4"><h2 className="font-semibold">All lectures <span className="text-slate-500">{items.length}</span></h2><div className="relative"><Search size={15} className="absolute left-3 top-3 text-slate-500"/><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search lectures" className="field pl-9"/></div></div>
      {filtered.map((item) => <article key={item._id} className="flex flex-col sm:flex-row sm:items-center gap-3 border-b border-slate-800 p-4 last:border-0"><div className="min-w-0 flex-1"><div className="flex items-center gap-2"><h3 className="font-medium truncate">{item.title}</h3><span className={`text-xs ${item.is_published ? "text-emerald-400" : "text-amber-400"}`}>{item.is_published ? "Published" : "Draft"}</span><span className="text-xs text-slate-500">{!item.access_mode || item.access_mode === "all_students" ? "All students" : `${item.allowed_student_ids?.length || 0} student${item.allowed_student_ids?.length === 1 ? "" : "s"}`}</span></div><p className="text-xs text-slate-500 mt-1">{item.course_title || item.subject_name} · {item.subject_name}{item.chapter_name ? ` · ${item.chapter_name}` : ""}</p></div><div className="flex gap-2"><button onClick={() => edit(item)} className="rounded-lg border border-slate-700 px-3 py-2 text-sm">Edit</button><button onClick={() => publish(item)} className="rounded-lg border border-slate-700 px-3 py-2 text-sm">{item.is_published ? "Unpublish" : "Publish"}</button><button aria-label="Delete lecture" onClick={() => remove(item)} className="rounded-lg border border-rose-900 px-3 py-2 text-rose-400"><Trash2 size={16}/></button></div></article>)}
      {!filtered.length && <div className="p-10 text-center text-slate-500"><Plus className="mx-auto mb-2"/>No lectures match your search.</div>}
    </section>
  </main></AdminShell>;
}
