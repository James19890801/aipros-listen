import {readMeeting} from "./lib/meeting-reads";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { api, type User } from "./lib/api";
import { AuthPage } from "./pages/AuthPage";
import { LocalMeetingPage } from "./pages/LocalMeetingPage";
import { DashboardPage } from "./pages/DashboardPage";
import { StudioPage } from "./pages/StudioPage";
import { SessionDetailPage } from "./pages/SessionDetailPage";
import { EditorPage } from "./pages/EditorPage";
import { HostRoomPage } from "./pages/HostRoomPage";
import { JoinPage } from "./pages/JoinPage";
import { WatchPage } from "./pages/WatchPage";
import { RecoveryBanner } from "./components/RecoveryBanner";
import "./index.css";
import "./pages/listening.css";
import "./pages/reading.css";
import "./pages/workspace.css";
import "./pages/appearance.css";
import "./pages/meeting-progress.css";
import "./pages/topic-map.css";
import "./pages/finish.css";
import {initialTone} from "./lib/listening-display";
import {tr} from "./lib/listening-locale";

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loaded, setLoaded] = useState(false);
  const location = useLocation();
  const isGuestRoute =
    location.pathname.startsWith("/join/") || location.pathname.startsWith("/watch/");

  const [unavailable,setUnavailable]=useState(false);
  const [attempt,retry]=useState(0);
  useEffect(()=>readMeeting<{user:User|null}>("/api/auth/me",res=>{
    setUser(res.user);setLoaded(true);setUnavailable(false);
  },()=>setUnavailable(true)),[attempt]);

  const logout = async () => {
    await api("/api/auth/logout", { body: {} });
    setUser(null);
  };

  if (!loaded && !isGuestRoute) {
    if(unavailable)return <div role="status" className="lt-offline">{tr("正在重新连接…")}<button onClick={()=>retry(n=>n+1)}>{tr("重新连接")}</button></div>;
    if(location.pathname!=="/")return <div className="p-6 text-sm text-gray-400">Loading…</div>;
    return <div className="lt-opening" data-tone={initialTone()} role="status" aria-label={tr("读取会议中…")}><i/><i/><i/></div>;
  }

  return (
    <>
      <Routes>
        <Route path="/join/:inviteToken" element={<JoinPage />} />
        <Route path="/watch/:watchToken" element={<WatchPage />} />
        <Route path="/auth" element={<AuthPage onAuthed={setUser} />} />
        {user ? (
          <>
            <Route path="/" element={<LocalMeetingPage user={user} onLogout={() => void logout()} />} />
            <Route path="/studios" element={<DashboardPage user={user} onLogout={() => void logout()} />} />
            <Route path="/studios/:studioId" element={<StudioPage />} />
            <Route path="/sessions/:sessionId" element={<SessionDetailPage />} />
            <Route path="/sessions/:sessionId/room" element={<HostRoomPage />} />
            <Route path="/recordings/:recordingId/edit" element={<EditorPage />} />
          </>
        ) : (
          <Route path="*" element={<Navigate to="/auth" replace />} />
        )}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <RecoveryBanner />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>
);
