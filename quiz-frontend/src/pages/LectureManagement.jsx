import { useEffect, useMemo, useState } from "react";
import { Film, Plus, Search, Trash2, Upload, X } from "lucide-react";
import toast from "react-hot-toast";
import AdminShell from "../components/AdminShell";
import { apiRequest } from "../utils/api";

const empty = { title: "", description: "", subject_id: "", subject_name: "", chapter_id: "", chapter_name: "", thumbnail_url: "", video_id: "", duration: "", is_published: false };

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
  const [form, setForm] = useState(empty);
  const [editing, setEditing] = useState(null);
  const [video, setVideo] = useState(null);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const refresh = async () => { const [list, subjects] = await Promise.all([apiRequest("/admin/lectures"), apiRequest("/admin/lecture-catalog")]); setItems(list); setCatalog(subjects); };
  useEffect(() => { refresh().catch((e) => toast.error(e.message)); }, []);
  const selectedSubject = catalog.find((s) => s.id === form.subject_id);
  const filtered = useMemo(() => items.filter((x) => `${x.title} ${x.subject_name} ${x.chapter_name}`.toLowerCase().includes(search.toLowerCase())), [items, search]);
  const set = (key, value) => setForm((old) => ({ ...old, [key]: value }));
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
    if (!form.video_id) { toast.error("Upload a video before saving"); return; }
    setBusy(true);
    try { const payload = { ...form, duration: form.duration ? Number(form.duration) : null };
      if (editing) await apiRequest(`/admin/lectures/${editing}`, "PUT", payload); else await apiRequest("/admin/lectures", "POST", payload);
      toast.success(editing ? "Lecture updated" : "Lecture created"); reset(); await refresh();
    } catch (error) { toast.error(error.message); } finally { setBusy(false); }
  };
  const edit = (item) => { setEditing(item._id); setForm({ ...empty, ...item, duration: item.duration || "" }); setVideo(null); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const publish = async (item) => { try { await apiRequest(`/admin/lectures/${item._id}/publish`, "POST", { is_published: !item.is_published }); await refresh(); } catch (e) { toast.error(e.message); } };
  const remove = async (item) => { if (!window.confirm(`Delete “${item.title}”?`)) return; try { await apiRequest(`/admin/lectures/${item._id}`, "DELETE"); await refresh(); toast.success("Lecture deleted"); } catch (e) { toast.error(e.message); } };

  return <AdminShell><main className="max-w-6xl mx-auto p-4 md:p-8 space-y-6 text-white">
    <header><div className="flex items-center gap-3"><Film className="text-indigo-400"/><div><h1 className="text-2xl font-bold">Lecture Management</h1><p className="text-slate-400 text-sm">Upload, organize and publish recorded classes.</p></div></div></header>
    <form onSubmit={save} className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 md:p-6 space-y-4">
      <div className="flex justify-between"><h2 className="font-semibold">{editing ? "Edit lecture" : "Create lecture"}</h2>{editing && <button type="button" onClick={reset} className="text-slate-400"><X size={18}/></button>}</div>
      <div className="grid md:grid-cols-2 gap-3">
        <input required value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="Lecture title" className="field" />
        <select required value={form.subject_id} onChange={(e) => { const subject = catalog.find((s) => s.id === e.target.value); setForm((old) => ({ ...old, subject_id: subject?.id || "", subject_name: subject?.name || "", chapter_id: "", chapter_name: "" })); }} className="field"><option value="">Select subject</option>{catalog.map((s) => <option key={s.id} value={s.id}>{s.course} · {s.name}</option>)}</select>
        <select value={form.chapter_id} onChange={(e) => { const chapter = selectedSubject?.chapters.find((x) => x.id === e.target.value); setForm((old) => ({ ...old, chapter_id: chapter?.id || "", chapter_name: chapter?.name || "" })); }} className="field"><option value="">No chapter / topic</option>{selectedSubject?.chapters.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <input type="number" min="0" value={form.duration} onChange={(e) => set("duration", e.target.value)} placeholder="Duration in seconds (optional)" className="field" />
      </div>
      <textarea value={form.description} onChange={(e) => set("description", e.target.value)} placeholder="Description" rows="3" className="field w-full" />
      <div className="grid sm:grid-cols-2 gap-3">
        <div className="flex gap-2"><input value={form.thumbnail_url} onChange={(e) => set("thumbnail_url", e.target.value)} placeholder="Thumbnail URL (optional)" className="field flex-1"/><label className="cursor-pointer rounded-xl border border-slate-700 px-3 py-2 text-sm">Image<input hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={async (e) => { const file = e.target.files?.[0]; if (!file) return; const body = new FormData(); body.append("file", file); try { const token = localStorage.getItem("token"); const response = await fetch(`${import.meta.env.VITE_API_URL || "/api"}/admin/upload-question-image`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body }); const result = await response.json(); if (!response.ok) throw new Error(result.detail || "Image upload failed"); set("thumbnail_url", result.url); } catch (error) { toast.error(error.message); } }}/></label></div>
        <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-slate-700 px-4 py-3 text-sm text-slate-300"><Upload size={16}/><span>{video?.name || (form.video_id ? "Video uploaded · select to replace" : "Choose recorded video")}</span><input hidden type="file" accept="video/mp4,video/quicktime,video/webm,video/x-matroska" onChange={(e) => uploadVideo(e.target.files?.[0])}/></label>
      </div>
      {busy && progress > 0 && <div className="h-2 rounded-full bg-slate-800"><div className="h-2 rounded-full bg-indigo-500 transition-all" style={{ width: `${progress}%` }}/></div>}
      {form.video_id && <p className="text-xs text-emerald-400">Stream video ID: {form.video_id}</p>}
      <label className="flex items-center gap-2 text-sm text-slate-300"><input type="checkbox" checked={form.is_published} onChange={(e) => set("is_published", e.target.checked)}/> Publish now</label>
      <button disabled={busy} className="rounded-xl bg-indigo-600 px-5 py-2.5 font-semibold disabled:opacity-50">{busy ? "Working…" : editing ? "Save changes" : "Create lecture"}</button>
    </form>
    <section className="rounded-2xl border border-slate-800 bg-slate-900/50 overflow-hidden"><div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 p-4"><h2 className="font-semibold">All lectures <span className="text-slate-500">{items.length}</span></h2><div className="relative"><Search size={15} className="absolute left-3 top-3 text-slate-500"/><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search lectures" className="field pl-9"/></div></div>
      {filtered.map((item) => <article key={item._id} className="flex flex-col sm:flex-row sm:items-center gap-3 border-b border-slate-800 p-4 last:border-0"><div className="min-w-0 flex-1"><div className="flex items-center gap-2"><h3 className="font-medium truncate">{item.title}</h3><span className={`text-xs ${item.is_published ? "text-emerald-400" : "text-amber-400"}`}>{item.is_published ? "Published" : "Draft"}</span></div><p className="text-xs text-slate-500 mt-1">{item.subject_name}{item.chapter_name ? ` · ${item.chapter_name}` : ""}</p></div><div className="flex gap-2"><button onClick={() => edit(item)} className="rounded-lg border border-slate-700 px-3 py-2 text-sm">Edit</button><button onClick={() => publish(item)} className="rounded-lg border border-slate-700 px-3 py-2 text-sm">{item.is_published ? "Unpublish" : "Publish"}</button><button aria-label="Delete lecture" onClick={() => remove(item)} className="rounded-lg border border-rose-900 px-3 py-2 text-rose-400"><Trash2 size={16}/></button></div></article>)}
      {!filtered.length && <div className="p-10 text-center text-slate-500"><Plus className="mx-auto mb-2"/>No lectures match your search.</div>}
    </section>
  </main></AdminShell>;
}
