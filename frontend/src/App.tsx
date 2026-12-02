import { AppShell } from './components/AppShell';
import { Toasts } from './components/toast';
import RoutePage from './features/route/RoutePage';

export default function App() {
  return (
    <AppShell>
      <RoutePage />
      <Toasts />
    </AppShell>
  );
}
