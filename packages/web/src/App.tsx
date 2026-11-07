import { Notices } from './lib/notices.js';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router';
import { AuthProvider, useAuth } from './lib/auth-context.js';
import Layout from './components/layout/Layout.js';
import Login from './pages/Login.js';
import DeviceList from './pages/DeviceList.js';
import DeviceControl from './pages/DeviceControl.js';
import IosControl from './pages/IosControl.js';
import AdminUsers from './pages/AdminUsers.js';
import AdminTeams from './pages/AdminTeams.js';
import AdminPools from './pages/AdminPools.js';
import AdbKeys from './pages/AdbKeys.js';
import ApiTokens from './pages/ApiTokens.js';
import FarmSettings from './pages/FarmSettings.js';
import Artifacts from './pages/Artifacts.js';
import DeviceScreen from './pages/DeviceScreen.js';
import AuditLog from './pages/AuditLog.js';
import Feedback from './pages/Feedback.js';
import Bookings from './pages/Bookings.js';
import ChangePassword from './pages/ChangePassword.js';
import Dashboard from './pages/Dashboard.js';
import type { ReactNode } from 'react';
import { I18nProvider } from './lib/i18n/index.js';
import { ThemeProvider } from './lib/theme.js';
import { SettingsProvider, useHiddenNav } from './lib/settings-context.js';
import { NavGuardProvider } from './lib/nav-guard.js';
import { isAdminOnlyPath, isHiddenPath } from './components/layout/nav-items.js';
import { useT } from './lib/i18n/index.js';

function ProtectedRoute({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const t = useT();
  if (loading) {
    return (
      <div className="min-h-screen bg-canvas flex items-center justify-center">
        <p className="text-content-muted">{t('common.loading')}</p>
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  // An account forced to change its password gets 403 from the API anyway — send
  // it straight where it can do something, instead of showing empty screens.
  if (user.mustChangePassword) return <Navigate to="/change-password" replace />;
  return (
    <SettingsProvider>
      <HiddenRouteGuard>
        <Layout>{children}</Layout>
      </HiddenRouteGuard>
    </SettingsProvider>
  );
}

/**
 * A tab hidden by an admin must also be unreachable from the address bar —
 * otherwise an old link or browser bookmark would lead to a page no longer in the
 * UI.
 *
 * This is tidiness, not access control: the API stays open to scripts, and
 * permissions decide what someone may not do.
 */
function HiddenRouteGuard({ children }: { children: ReactNode }) {
  const hidden = useHiddenNav();
  const location = useLocation();
  const { user } = useAuth();
  if (isHiddenPath(location.pathname, hidden)) {
    return <Navigate to="/" replace />;
  }
  // Admin screens typed in by URL showed their forms to anyone; the API then said 403.
  const isAdmin = user?.role === 'admin' || user?.role === 'super-admin';
  if (!isAdmin && isAdminOnlyPath(location.pathname)) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

/**
 * Protected route without the nav bar.
 *
 * A standalone window should show just the phone — a tab bar would take space and
 * invite navigating in a window that exists precisely to avoid that. The session
 * restores the same way as the main window, via the refresh cookie, so the new
 * window needs no re-login.
 */
function BareRoute({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function PublicRoute({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (user) return <Navigate to="/" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <BrowserRouter>
      <ThemeProvider>
      <I18nProvider>
      <AuthProvider>
        <NavGuardProvider>
        <Routes>
          <Route
            path="/login"
            element={
              <PublicRoute>
                <Login />
              </PublicRoute>
            }
          />
          <Route
            path="/"
            element={
              <ProtectedRoute>
                <DeviceList />
              </ProtectedRoute>
            }
          />
          <Route
            path="/devices/:serial"
            element={
              <ProtectedRoute>
                <DeviceControl />
              </ProtectedRoute>
            }
          />
          <Route
            path="/ios/:serial"
            element={
              <ProtectedRoute>
                <IosControl />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <Dashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/users"
            element={
              <ProtectedRoute>
                <AdminUsers />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/teams"
            element={
              <ProtectedRoute>
                <AdminTeams />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/pools"
            element={
              <ProtectedRoute>
                <AdminPools />
              </ProtectedRoute>
            }
          />
          <Route
            path="/bookings"
            element={
              <ProtectedRoute>
                <Bookings />
              </ProtectedRoute>
            }
          />
          <Route
            path="/artifacts"
            element={
              <ProtectedRoute>
                <Artifacts />
              </ProtectedRoute>
            }
          />
          <Route
            path="/devices/:serial/screen"
            element={
              <BareRoute>
                <DeviceScreen />
              </BareRoute>
            }
          />
          <Route
            path="/audit"
            element={
              <ProtectedRoute>
                <AuditLog />
              </ProtectedRoute>
            }
          />
          <Route
            path="/feedback"
            element={
              <ProtectedRoute>
                <Feedback />
              </ProtectedRoute>
            }
          />
          <Route
            path="/settings/farm"
            element={
              <ProtectedRoute>
                <FarmSettings />
              </ProtectedRoute>
            }
          />
          <Route
            path="/settings/tokens"
            element={
              <ProtectedRoute>
                <ApiTokens />
              </ProtectedRoute>
            }
          />
          <Route
            path="/settings/adb-keys"
            element={
              <ProtectedRoute>
                <AdbKeys />
              </ProtectedRoute>
            }
          />
          <Route path="/change-password" element={<ChangePassword />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </NavGuardProvider>
        <Notices />
      </AuthProvider>
      </I18nProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
}
