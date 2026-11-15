import { useCallback, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import type { Vault } from "../auth/vault.js";
import { EngineProvider } from "../engine-context.js";
import { SyncProvider } from "../sync-context.js";
import { wipeThisDevice } from "../wipe.js";
import { Shell } from "./Shell.js";
import { About } from "./screens/About.js";
import { AccessRevoked } from "./screens/AccessRevoked.js";
import { AddDevice } from "./screens/AddDevice.js";
import { Article } from "./screens/Article.js";
import { Attachments } from "./screens/Attachments.js";
import { AuditEntry } from "./screens/AuditEntry.js";
import { Changelog } from "./screens/Changelog.js";
import { Devices } from "./screens/Devices.js";
import { DevSeed } from "./screens/DevSeed.js";
import { DivergenceReview } from "./screens/DivergenceReview.js";
import { Education } from "./screens/Education.js";
import { Home } from "./screens/Home.js";
import { Login } from "./screens/Login.js";
import { PatientAudit } from "./screens/PatientAudit.js";
import { PatientForm } from "./screens/PatientForm.js";
import { PatientList } from "./screens/PatientList.js";
import { PatientProfile } from "./screens/PatientProfile.js";
import { PatientRecord } from "./screens/PatientRecord.js";
import { RecoverAccess } from "./screens/RecoverAccess.js";
import { SessionForm } from "./screens/SessionForm.js";
import { SyncStatus } from "./screens/SyncStatus.js";
import { Team } from "./screens/Team.js";

export function App() {
  const [vault, setVault] = useState<Vault>();
  const [revoked, setRevoked] = useState(false);

  // Stable, or every render would hand SyncProvider a new callback and restart
  // the sync cycle it keys on. The wipe runs after the screen has changed, so a
  // nurse is never left watching a tree read from stores being deleted.
  const onRevoked = useCallback(() => {
    setRevoked(true);
    void wipeThisDevice();
  }, []);

  if (revoked) return <AccessRevoked />;

  if (!vault) {
    return (
      <BrowserRouter>
        <Login onLogin={setVault} />
      </BrowserRouter>
    );
  }

  return (
    <EngineProvider vault={vault}>
      <SyncProvider vault={vault} onRevoked={onRevoked}>
        <BrowserRouter>
          <Routes>
            <Route element={<Shell />}>
              <Route index element={<Home actorName={vault.actorName} />} />
              <Route path="patients" element={<PatientList />} />
              <Route path="patients/new" element={<PatientForm />} />
              <Route path="patients/:id/edit" element={<PatientForm />} />
              <Route path="patients/:id" element={<PatientProfile />} />
              <Route path="patients/:id/print" element={<PatientRecord />} />
              <Route path="patients/:id/history" element={<PatientAudit />} />
              <Route path="patients/:id/history/:opId" element={<AuditEntry />} />
              <Route path="patients/:id/sessions/new" element={<SessionForm />} />
              <Route path="patients/:id/sessions/:sessionId" element={<SessionForm />} />
              <Route path="education" element={<Education />} />
              <Route path="education/:slug" element={<Article />} />
              <Route path="attachments" element={<Attachments />} />
              <Route path="sync" element={<SyncStatus />} />
              <Route path="sync/divergences" element={<DivergenceReview />} />
              <Route path="devices" element={<Devices vault={vault} />} />
              <Route path="devices/add" element={<AddDevice vault={vault} />} />
              <Route
                path="recuperar"
                element={<RecoverAccess vault={vault} onVaultChange={setVault} />}
              />
              <Route path="about" element={<About />} />
              <Route path="about/equipe" element={<Team />} />
              <Route path="about/historico" element={<Changelog />} />
              {/* Development-only — never reachable in a production build. */}
              {import.meta.env.DEV && <Route path="dev/seed" element={<DevSeed />} />}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </SyncProvider>
    </EngineProvider>
  );
}
