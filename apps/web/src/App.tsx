import { Component, lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { BarChart3, BookOpenText, Handshake, LayoutGrid, Receipt, Settings, ShieldCheck, Trash2, Truck, UserRound, Users } from 'lucide-react';
import { Toaster } from './components/shared/Toast';
import { AppProvider, useApp, useData } from './app/context';
import { DialogHost } from './app/dialog';
import { listInsurance } from './core/repo/insurance';
import { Mark } from './ui/Brand';
import { Shell, type NavGroup } from './ui/Shell';
import { AuthProvider, useAuth } from './app/auth';
import AuthPage from './pages/auth/AuthPage';
import Dashboard from './pages/Dashboard';
import Landing from './pages/Landing';

const AdaList = lazy(() => import('./pages/ada/AdaList'));
const AdaForm = lazy(() => import('./pages/ada/AdaForm'));
const AdaDetail = lazy(() => import('./pages/ada/AdaDetail'));
const PartyList = lazy(() => import('./pages/parties/PartyList'));
const PartyForm = lazy(() => import('./pages/parties/PartyForm'));
const PartyDetail = lazy(() => import('./pages/parties/PartyDetail'));
const TripList = lazy(() => import('./pages/trips/TripList'));
const TripForm = lazy(() => import('./pages/trips/TripForm'));
const CaseSheet = lazy(() => import('./pages/trips/CaseSheet'));
const BillList = lazy(() => import('./pages/bills/BillList'));
const BillForm = lazy(() => import('./pages/bills/BillForm'));
const BillDetail = lazy(() => import('./pages/bills/BillDetail'));
const InsuranceList = lazy(() => import('./pages/insurance/InsuranceList'));
const InsuranceForm = lazy(() => import('./pages/insurance/InsuranceForm'));
const InsuranceDetail = lazy(() => import('./pages/insurance/InsuranceDetail'));
const Reports = lazy(() => import('./pages/reports/Reports'));
const PartnerShare = lazy(() => import('./pages/shares/PartnerShare'));
const SearchPage = lazy(() => import('./pages/SearchPage'));
const RecycleBin = lazy(() => import('./pages/settings/RecycleBin'));
const SettingsPage = lazy(() => import('./pages/settings/SettingsPage'));
const ProfilePage = lazy(() => import('./pages/ProfilePage'));


class RouteErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false };
  static getDerivedStateFromError() { return { hasError: true }; }
  componentDidCatch(err: Error) {
    const msg = String(err?.message ?? '');
    if (/Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError/i.test(msg)) {
      const key = 'tk-chunk-reload';
      if (!sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, '1');
        window.location.reload();
      }
    }
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="flex-1 grid place-items-center p-8 text-center">
          <div className="max-w-sm rounded-2xl border border-line bg-surface p-6">
            <p className="text-[15px] font-medium text-content">New update loaded</p>
            <p className="mt-1 text-[13px] text-content-muted">Please refresh the page to continue.</p>
            <button type="button" onClick={() => window.location.reload()} className="mt-4 rounded-xl bg-brand px-4 py-2 text-[13px] font-semibold text-black">Refresh</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function AppFrame() {
  const { t } = useApp();
  const { data: alerts } = useData(async (db) => (await listInsurance(db)).filter((i) => i.status !== 'active').length);
  const groups: NavGroup[] = [
    {
      heading: t('web.nav.overview'),
      items: [
        { to: '/', label: t('web.dashboard'), Icon: LayoutGrid },
        { to: '/reports', label: t('modules.reports'), Icon: BarChart3 },
        { to: '/shares', label: 'Partner Share', Icon: Handshake },
      ],
    },
    {
      heading: t('home.khata'),
      items: [
        { to: '/ada', label: t('web.ada.tipEntry'), Icon: BookOpenText },
        { to: '/parties', label: t('modules.parties'), Icon: Users },
        { to: '/trips', label: t('modules.trips'), Icon: Truck },
        { to: '/bills', label: t('modules.bills'), Icon: Receipt },
        { to: '/insurance', label: t('modules.insurance'), Icon: ShieldCheck, badge: alerts || undefined },
      ],
    },
    {
      heading: t('web.nav.system'),
      items: [
        { to: '/profile', label: t('web.auth.profile.title'), Icon: UserRound },
        { to: '/settings', label: t('modules.settings'), Icon: Settings },
        { to: '/bin', label: t('settings.bin'), Icon: Trash2 },
      ],
    },
  ];
  return (
    <Shell groups={groups}>
          <RouteErrorBoundary><Suspense fallback={<div className="flex-1 grid place-items-center py-16 text-[13px] text-content-muted">Loading...</div>}>
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/ada" element={<AdaList />} />
              <Route path="/ada/new" element={<AdaForm />} />
              <Route path="/ada/:id" element={<AdaDetail />} />
              <Route path="/ada/:id/edit" element={<AdaForm />} />
              <Route path="/receipts" element={<Navigate to="/parties" replace />} />
              <Route path="/parties" element={<PartyList />} />
              <Route path="/parties/new" element={<PartyForm />} />
              <Route path="/parties/:id" element={<PartyDetail />} />
              <Route path="/parties/:id/edit" element={<PartyForm />} />
              <Route path="/trips" element={<TripList />} />
              <Route path="/trips/new" element={<TripForm />} />
              <Route path="/trips/leg/:legId/edit" element={<TripForm />} />
              <Route path="/trips/:caseId" element={<CaseSheet />} />
              <Route path="/bills" element={<BillList />} />
              <Route path="/bills/new" element={<BillForm />} />
              <Route path="/bills/:id" element={<BillDetail />} />
              <Route path="/bills/:id/edit" element={<BillForm />} />
              <Route path="/insurance" element={<InsuranceList />} />
              <Route path="/insurance/new" element={<InsuranceForm />} />
              <Route path="/insurance/:id" element={<InsuranceDetail />} />
              <Route path="/insurance/:id/edit" element={<InsuranceForm />} />
              <Route path="/reports" element={<Reports />} />
              <Route path="/shares" element={<PartnerShare />} />
              <Route path="/search" element={<SearchPage />} />
              <Route path="/bin" element={<RecycleBin />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/profile" element={<ProfilePage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense></RouteErrorBoundary>
    </Shell>
  );
}

function Splash({ error }: { error?: unknown }) {
  return (
    <div className="min-h-viewport grid place-items-center p-6 text-center">
      <div className="flex flex-col items-center gap-4">
        <Mark size={48} />
        {error ? (
          <p className="text-[14px] text-content-muted max-w-sm">
            The data could not be opened in this browser. Allow site storage, or try another browser such as Chrome or Edge.
          </p>
        ) : (
          <p className="text-[14px] text-content-subtle">Opening Truck Khata</p>
        )}
      </div>
    </div>
  );
}

/** Signed out: the landing page, sign in and sign up. Signed in: the app, and the landing page at /welcome. */
function Gate() {
  const { user, ready } = useAuth();
  const location = useLocation();
  if (!ready) return <Splash />;
  if (!user) {
    return (
      <Routes>
        <Route path="/login" element={<AuthPage mode="signin" />} />
        <Route path="/signup" element={<AuthPage mode="signup" />} />
        <Route path="/" element={<Landing />} />
        <Route path="/welcome" element={<Landing />} />
        <Route path="*" element={<Navigate to="/login" replace state={{ from: location.pathname }} />} />
      </Routes>
    );
  }
  if (location.pathname === '/login' || location.pathname === '/signup') return <Navigate to="/" replace />;
  if (location.pathname === '/welcome') return <Landing />;
  return <AppFrame />;
}

export default function App() {
  return (
    <BrowserRouter>
      <AppProvider splash={(error) => <Splash error={error} />}>
        <AuthProvider>
          <Gate />
        </AuthProvider>
        <DialogHost />
        <Toaster />
      </AppProvider>
    </BrowserRouter>
  );
}
