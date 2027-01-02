import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Animated, FlatList, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { WebView } from "react-native-webview";
import API from "../api/client";
import { useAppSettings } from "../context/AppSettingsContext";

const timeLabel = (value = 0) => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;

function LecturePlayer({ lecture, onBack, colors, accent }) {
  const [embedUrl, setEmbedUrl] = useState("");
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState(0);
  const [resumeAt, setResumeAt] = useState(0);
  const [duration, setDuration] = useState(lecture.duration || 0);
  const [speedIndex, setSpeedIndex] = useState(2);
  const web = useRef(null);
  const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];
  const lastSaved = useRef(0);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [detail, saved] = await Promise.all([
          API.get(`/lectures/${lecture._id}`),
          API.get(`/lectures/${lecture._id}/progress`).catch(() => ({ data: { last_position: 0 } })),
        ]);
        if (!alive) return;
        if (!detail.data.embed_url) throw new Error("Playback unavailable");
        setEmbedUrl(detail.data.embed_url);
        const position = saved.data.last_position || 0;
        setProgress(position);
        setResumeAt(position);
      } catch {
        if (alive) setFailed(true);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [lecture._id]);

  const videoUrl = useMemo(() => {
    if (!embedUrl) return "";
    const separator = embedUrl.includes("?") ? "&" : "?";
    return `${embedUrl}${separator}autoplay=1&title=0&byline=0&playsinline=1`;
  }, [embedUrl]);
  const html = useMemo(() => `<html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><style>html,body{margin:0;background:#000;width:100%;height:100%;overflow:hidden}iframe{border:0;width:100%;height:100%}</style></head><body><iframe id="vimeo" src="${videoUrl}" allow="autoplay;fullscreen;picture-in-picture" allowfullscreen></iframe><script src="https://player.vimeo.com/api/player.js"></script><script>const frame=document.getElementById('vimeo');const player=new Vimeo.Player(frame);const startAt=${Math.max(0, resumeAt)};player.ready().then(()=>{if(startAt>0)player.setCurrentTime(startAt).catch(()=>{});window.ReactNativeWebView.postMessage(JSON.stringify({type:'ready'}));});player.on('timeupdate',d=>window.ReactNativeWebView.postMessage(JSON.stringify({type:'time',currentTime:d.seconds,duration:d.duration})));player.on('error',()=>window.ReactNativeWebView.postMessage(JSON.stringify({type:'error'})));window.seekBy=s=>player.getCurrentTime().then(t=>player.setCurrentTime(Math.max(0,t+s)));window.setRate=r=>player.setPlaybackRate(r).catch(()=>{});</script></body></html>`, [videoUrl, resumeAt]);

  const saveProgress = (position = progress, total = duration) => {
    API.post(`/lectures/${lecture._id}/progress`, { last_position: Math.floor(position), completed: total > 0 && position >= total - 8 }).catch(() => {});
  };
  const handleMessage = ({ nativeEvent }) => {
    try {
      const data = JSON.parse(nativeEvent.data);
      if (data.type === "ready") setLoading(false);
      if (data.type === "error") { setFailed(true); setLoading(false); }
      if (data.type === "time") {
        const seconds = Math.floor(data.currentTime || 0);
        setProgress(seconds);
        if (data.duration) setDuration(data.duration);
        if (seconds - lastSaved.current >= 10) { lastSaved.current = seconds; saveProgress(seconds, data.duration || duration); }
      }
    } catch { /* Ignore player messages that are not JSON. */ }
  };
  const exitPlayer = () => { saveProgress(); onBack(); };
  const seek = (seconds) => web.current?.injectJavaScript(`window.seekBy&&window.seekBy(${seconds});true;`);

  return <ScrollView style={{ flex: 1, backgroundColor: colors.background }} contentContainerStyle={styles.playerPage}>
    <Pressable onPress={exitPlayer} style={styles.back}><Ionicons name="arrow-back" size={20} color={colors.text}/><Text style={{ color: colors.text, marginLeft: 8, fontWeight: "700" }}>All lectures</Text></Pressable>
    <View style={styles.videoFrame}>
      {videoUrl ? <WebView key={videoUrl} ref={web} source={{ html }} javaScriptEnabled domStorageEnabled allowsFullscreenVideo mediaPlaybackRequiresUserAction={false} onMessage={handleMessage} onLoadEnd={() => setLoading(false)} onError={() => { setFailed(true); setLoading(false); }} /> : null}
      {loading && <View style={styles.videoOverlay} pointerEvents="none"><ActivityIndicator size="large" color="#fff"/><Text style={styles.loadingText}>Opening your lecture</Text></View>}
      {failed && <View style={styles.videoOverlay}><Ionicons name="cloud-offline-outline" size={30} color="#fff"/><Text style={styles.failureText}>Video couldn’t be loaded.</Text><Pressable onPress={() => { setFailed(false); setLoading(true); web.current?.reload(); }} style={[styles.retry, { backgroundColor: accent }]}><Text style={styles.retryText}>Try again</Text></Pressable></View>}
    </View>
    <View style={styles.playerInfo}>
      <Text style={[styles.eyebrow, { color: accent }]}>{lecture.subject_name || "RECORDED CLASS"}</Text>
      <Text style={[styles.playerTitle, { color: colors.text }]}>{lecture.title}</Text>
      <Text style={[styles.meta, { color: colors.textSubtle }]}>{lecture.chapter_name || "Lecture"}{duration ? `  ·  ${timeLabel(duration)}` : ""}</Text>
      {!!lecture.description && <Text style={[styles.description, { color: colors.textMuted }]}>{lecture.description}</Text>}
      <View style={[styles.controls, { borderColor: colors.border, backgroundColor: colors.surface }]}>
        <Pressable onPress={() => seek(-10)} style={styles.controlButton}><Ionicons name="play-back" size={21} color={colors.text}/><Text style={[styles.controlCaption, { color: colors.textSubtle }]}>10s</Text></Pressable>
        <View style={styles.progressReadout}><Text style={[styles.progressTime, { color: colors.text }]}>{timeLabel(progress)}</Text><Text style={{ color: colors.textGhost }}> / {timeLabel(duration)}</Text></View>
        <Pressable onPress={() => seek(10)} style={styles.controlButton}><Ionicons name="play-forward" size={21} color={colors.text}/><Text style={[styles.controlCaption, { color: colors.textSubtle }]}>10s</Text></Pressable>
        <Pressable onPress={() => { const next = (speedIndex + 1) % speeds.length; setSpeedIndex(next); web.current?.injectJavaScript(`window.setRate&&window.setRate(${speeds[next]});true;`); }} style={[styles.speedButton, { backgroundColor: `${accent}20` }]}><Text style={{ color: accent, fontWeight: "800" }}>{speeds[speedIndex]}×</Text></Pressable>
      </View>
    </View>
  </ScrollView>;
}

function AnimatedCard({ children, style, onPress, accent }) {
  const scale = useRef(new Animated.Value(1)).current;
  return <Animated.View style={[style, { transform: [{ scale }] }]}><Pressable onPress={onPress} onPressIn={() => Animated.spring(scale, { toValue: 0.975, useNativeDriver: true, speed: 30 }).start()} onPressOut={() => Animated.spring(scale, { toValue: 1, useNativeDriver: true, speed: 24 }).start()}>{children}</Pressable></Animated.View>;
}

export default function RecordedLecturesScreen() {
  const { themeColors: colors, accentOption } = useAppSettings();
  const accent = accentOption?.colors?.[0] || colors.primary;
  const [courses, setCourses] = useState([]);
  const [lectures, setLectures] = useState([]);
  const [course, setCourse] = useState(null);
  const [subject, setSubject] = useState(null);
  const [selected, setSelected] = useState(null);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const fade = useRef(new Animated.Value(0)).current;
  const lift = useRef(new Animated.Value(14)).current;
  useEffect(() => { Animated.parallel([Animated.timing(fade, { toValue: 1, duration: 420, useNativeDriver: true }), Animated.spring(lift, { toValue: 0, useNativeDriver: true, speed: 15, bounciness: 3 })]).start(); }, [fade, lift]);
  const fetchCourses = () => { setLoading(true); setError(""); API.get("/lectures/subjects").then(({ data }) => setCourses(data)).catch(() => setError("Could not load recorded lectures. Check your connection and retry.")).finally(() => setLoading(false)); };
  useEffect(fetchCourses, []);
  const openCourse = async (item) => { setCourse(item); setSubject(null); setQuery(""); setLoading(true); setError(""); try { const response = await API.get(`/lectures?course_id=${encodeURIComponent(item.id)}`); setLectures(response.data); } catch { setError("Could not load lectures. Please retry."); } finally { setLoading(false); } };
  const visible = useMemo(() => lectures.filter((item) => (!subject || item.subject_id === subject.id) && `${item.title} ${item.chapter_name || ""}`.toLowerCase().includes(query.toLowerCase())), [lectures, query, subject]);
  const subjectGroups = useMemo(() => [...new Map(lectures.map((item) => [item.subject_id, { id: item.subject_id, name: item.subject_name, items: lectures.filter((lecture) => lecture.subject_id === item.subject_id) }])).values()], [lectures]);
  if (selected) return <LecturePlayer lecture={selected} colors={colors} accent={accent} onBack={() => setSelected(null)}/>;
  const heading = subject?.name || course?.name || "Recorded lectures";
  const breadcrumb = subject ? `${course?.name || "Course"}  /  ${subject.name}` : course ? `YOUR LEARNING SPACE  /  ${course.name}` : "YOUR LEARNING SPACE";
  const goBack = () => { if (subject) setSubject(null); else { setCourse(null); setLectures([]); } setQuery(""); setError(""); };

  return <View style={[styles.page, { backgroundColor: colors.background }]}>
    <Animated.View style={{ flex: 1, opacity: fade, transform: [{ translateY: lift }] }}>
      <FlatList
        key={subject ? "lectures" : course ? "subjects" : "courses"}
        data={loading || error ? [] : !course ? courses : !subject ? subjectGroups : visible}
        keyExtractor={(item) => item.id || item._id}
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={<>
          <View style={styles.topLine}><View style={[styles.brandMark, { backgroundColor: `${accent}20` }]}><Ionicons name="play" size={15} color={accent}/></View><Text style={[styles.brand, { color: colors.textMuted }]}>DR. ANCHAL’S CLASSES</Text><View style={{ flex: 1 }}/><View style={[styles.liveDot, { backgroundColor: accent }]}/><Text style={[styles.topLabel, { color: colors.textSubtle }]}>LEARN AT YOUR PACE</Text></View>
          <LinearGradient colors={colors.isLight ? ["#ffffff", "#f1edff"] : ["#18152a", "#100e1d"]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[styles.hero, { borderColor: colors.border }]}>
            <View pointerEvents="none" style={[styles.heroGlow, { backgroundColor: `${accent}18` }]}/>
            <Text style={[styles.eyebrow, { color: accent }]}>{breadcrumb.toUpperCase()}</Text>
            <Text style={[styles.heading, { color: colors.text }]}>{heading}</Text>
            <Text style={[styles.heroSubtitle, { color: colors.textMuted }]}>{subject ? `${visible.length} classes ready when you are` : course ? `${lectures.length} lessons in this course` : "Pick up where curiosity takes you."}</Text>
            <View style={styles.heroBottom}><View style={[styles.heroIcon, { backgroundColor: `${accent}20` }]}><Ionicons name={course ? "book-outline" : "sparkles-outline"} size={21} color={accent}/></View><View><Text style={[styles.heroStat, { color: colors.text }]}>{subject ? `${visible.length} lessons` : course ? `${subjectGroups.length} subjects` : `${courses.length} courses`}</Text><Text style={[styles.heroStatCaption, { color: colors.textSubtle }]}>VIDEO LIBRARY</Text></View><View style={{ flex: 1 }}/>{course && <Pressable onPress={goBack} style={[styles.backPill, { borderColor: colors.border }]}><Ionicons name="arrow-back" size={15} color={colors.textMuted}/><Text style={[styles.backPillText, { color: colors.textMuted }]}>{subject ? "Subjects" : "Courses"}</Text></Pressable>}</View>
          </LinearGradient>
          <View style={styles.sectionHeading}><View><Text style={[styles.sectionTitle, { color: colors.text }]}>{subject ? "Your lessons" : course ? "Explore subjects" : "Choose a course"}</Text><Text style={[styles.sectionSubtitle, { color: colors.textSubtle }]}>{subject ? "A little progress adds up." : "Built for clear, focused learning."}</Text></View>{course && <View style={[styles.countPill, { backgroundColor: `${accent}18` }]}><Text style={{ color: accent, fontWeight: "800", fontSize: 12 }}>{visible.length || (subjectGroups.length && !subject ? subjectGroups.length : lectures.length)} TOTAL</Text></View>}</View>
          {course && subject && <View style={[styles.searchWrap, { backgroundColor: colors.surface, borderColor: colors.border }]}><Ionicons name="search" size={18} color={colors.textSubtle}/><TextInput value={query} onChangeText={setQuery} placeholder="Find a lecture or chapter" placeholderTextColor={colors.textSubtle} style={[styles.search, { color: colors.text }]}/>{query ? <Pressable onPress={() => setQuery("")}><Ionicons name="close-circle" size={18} color={colors.textSubtle}/></Pressable> : null}</View>}
          {loading && <View style={styles.loadingBlock}><ActivityIndicator color={accent}/><Text style={[styles.loadingLabel, { color: colors.textSubtle }]}>Getting things ready…</Text></View>}
          {!!error && <Pressable onPress={course ? () => openCourse(course) : fetchCourses} style={[styles.errorCard, { borderColor: `${colors.error}50`, backgroundColor: `${colors.error}10` }]}><Ionicons name="refresh-circle-outline" size={20} color={colors.error}/><Text style={{ color: colors.error, flex: 1 }}>{error}  Tap to retry</Text></Pressable>}
        </>}
        renderItem={({ item, index }) => {
          const isCourse = !course;
          const isSubject = !!course && !subject;
          const title = isCourse ? item.name : isSubject ? item.name : item.title;
          const count = isCourse ? item.lecture_count : isSubject ? item.items.length : null;
          const subtitle = isCourse ? `${count || 0} recorded ${count === 1 ? "lecture" : "lectures"}` : isSubject ? `${count} ${count === 1 ? "lesson" : "lessons"} · Subject` : `${item.chapter_name || "Recorded class"}${item.duration ? `  ·  ${timeLabel(item.duration)}` : ""}`;
          const onPress = isCourse ? () => openCourse(item) : isSubject ? () => setSubject(item) : () => setSelected(item);
          return <AnimatedCard onPress={onPress} accent={accent} style={{ marginBottom: 11 }}><View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            <View style={[styles.cardArt, { backgroundColor: `${accent}15` }]}>{!isSubject && item.thumbnail_url ? <Image source={{ uri: item.thumbnail_url }} style={styles.cardImage}/> : <LinearGradient colors={[`${accent}30`, `${accent}08`]} style={StyleSheet.absoluteFill}/>}<Ionicons name={isCourse ? "school-outline" : isSubject ? "book-outline" : "play"} size={isCourse ? 24 : 20} color={accent}/>{!isCourse && !isSubject && <View style={[styles.playBadge, { backgroundColor: accent }]}><Ionicons name="play" size={10} color="#fff"/></View>}</View>
            <View style={styles.cardCopy}><Text numberOfLines={1} style={[styles.cardTitle, { color: colors.text }]}>{title}</Text><Text numberOfLines={2} style={[styles.cardSubtitle, { color: colors.textSubtle }]}>{subtitle}</Text>{!isCourse && !isSubject && item.description ? <Text numberOfLines={1} style={[styles.cardDescription, { color: colors.textMuted }]}>{item.description}</Text> : null}</View>
            <View style={[styles.cardArrow, { backgroundColor: `${accent}12` }]}><Ionicons name="chevron-forward" size={16} color={accent}/></View>
          </View></AnimatedCard>;
        }}
        ListEmptyComponent={!loading && !error ? <View style={[styles.emptyCard, { borderColor: colors.border, backgroundColor: colors.surface }]}><View style={[styles.emptyIcon, { backgroundColor: `${accent}15` }]}><Ionicons name={query ? "search-outline" : "library-outline"} size={24} color={accent}/></View><Text style={[styles.emptyTitle, { color: colors.text }]}>{query ? "No matching lectures" : "Nothing here yet"}</Text><Text style={[styles.emptyHint, { color: colors.textSubtle }]}>{query ? "Try a different title or chapter." : "New classes will show up here."}</Text></View> : null}
      />
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1 }, listContent: { paddingHorizontal: 20, paddingTop: 15, paddingBottom: 34 }, topLine: { height: 34, flexDirection: "row", alignItems: "center", marginBottom: 14 }, brandMark: { width: 27, height: 27, borderRadius: 9, alignItems: "center", justifyContent: "center", marginRight: 9 }, brand: { fontSize: 10, fontWeight: "900", letterSpacing: 1.25 }, liveDot: { width: 6, height: 6, borderRadius: 3, marginRight: 6 }, topLabel: { fontSize: 8, letterSpacing: 0.8, fontWeight: "700" },
  hero: { borderWidth: 1, borderRadius: 25, padding: 21, minHeight: 197, overflow: "hidden", marginBottom: 26 }, heroGlow: { position: "absolute", width: 190, height: 190, borderRadius: 95, top: -95, right: -42 }, eyebrow: { fontSize: 9, fontWeight: "900", letterSpacing: 1.15 }, heading: { fontSize: 29, lineHeight: 35, fontWeight: "900", letterSpacing: -0.8, marginTop: 8 }, heroSubtitle: { fontSize: 13, marginTop: 4 }, heroBottom: { flexDirection: "row", alignItems: "center", marginTop: 19 }, heroIcon: { width: 39, height: 39, borderRadius: 13, alignItems: "center", justifyContent: "center", marginRight: 10 }, heroStat: { fontSize: 12, fontWeight: "800" }, heroStatCaption: { fontSize: 8, fontWeight: "800", letterSpacing: 1, marginTop: 2 }, backPill: { minHeight: 34, borderRadius: 12, borderWidth: 1, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10 }, backPillText: { fontSize: 11, fontWeight: "700" },
  sectionHeading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 15 }, sectionTitle: { fontSize: 18, fontWeight: "900", letterSpacing: -0.3 }, sectionSubtitle: { fontSize: 11, marginTop: 3 }, countPill: { borderRadius: 9, paddingHorizontal: 9, paddingVertical: 6 }, searchWrap: { height: 48, borderWidth: 1, borderRadius: 15, flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 13, marginBottom: 14 }, search: { flex: 1, height: "100%", fontSize: 13 },
  card: { minHeight: 84, borderWidth: 1, borderRadius: 19, padding: 10, flexDirection: "row", alignItems: "center" }, cardArt: { width: 61, height: 61, borderRadius: 14, overflow: "hidden", alignItems: "center", justifyContent: "center", marginRight: 12 }, cardImage: { ...StyleSheet.absoluteFillObject }, playBadge: { position: "absolute", right: 4, bottom: 4, width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center" }, cardCopy: { flex: 1, paddingVertical: 3 }, cardTitle: { fontSize: 14, fontWeight: "800", letterSpacing: -0.1 }, cardSubtitle: { fontSize: 11, marginTop: 4 }, cardDescription: { fontSize: 10, marginTop: 3 }, cardArrow: { width: 27, height: 27, borderRadius: 10, alignItems: "center", justifyContent: "center", marginLeft: 8 }, loadingBlock: { alignItems: "center", paddingVertical: 32 }, loadingLabel: { fontSize: 11, marginTop: 9 }, errorCard: { flexDirection: "row", alignItems: "center", gap: 9, padding: 14, borderRadius: 15, borderWidth: 1, marginBottom: 14 }, emptyCard: { borderRadius: 20, borderWidth: 1, borderStyle: "dashed", alignItems: "center", padding: 24, marginTop: 1 }, emptyIcon: { width: 48, height: 48, borderRadius: 16, alignItems: "center", justifyContent: "center" }, emptyTitle: { fontSize: 14, fontWeight: "800", marginTop: 12 }, emptyHint: { fontSize: 11, marginTop: 4 },
  playerPage: { paddingHorizontal: 17, paddingTop: 13, paddingBottom: 35 }, back: { height: 39, flexDirection: "row", alignItems: "center", marginBottom: 11 }, videoFrame: { width: "100%", aspectRatio: 16 / 9, backgroundColor: "#000", borderRadius: 20, overflow: "hidden", position: "relative" }, videoOverlay: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,.78)" }, loadingText: { color: "#fff", fontSize: 12, fontWeight: "600", marginTop: 11 }, failureText: { color: "#fff", marginVertical: 10, fontWeight: "700" }, retry: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 11 }, retryText: { color: "#fff", fontWeight: "800" }, playerInfo: { paddingHorizontal: 2, paddingTop: 20 }, playerTitle: { fontSize: 24, lineHeight: 30, fontWeight: "900", letterSpacing: -0.5, marginTop: 6 }, meta: { fontSize: 12, marginTop: 6 }, description: { fontSize: 13, lineHeight: 20, marginTop: 14 }, controls: { borderWidth: 1, borderRadius: 17, minHeight: 65, marginTop: 19, paddingHorizontal: 10, flexDirection: "row", alignItems: "center", justifyContent: "space-around" }, controlButton: { flexDirection: "row", alignItems: "center", gap: 2, padding: 5 }, controlCaption: { fontSize: 9, fontWeight: "700" }, progressReadout: { flexDirection: "row", alignItems: "center" }, progressTime: { fontSize: 12, fontWeight: "800" }, speedButton: { minWidth: 40, height: 35, borderRadius: 11, alignItems: "center", justifyContent: "center" },
});
