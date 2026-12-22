import DashboardLayout from '@/app/(dashboard)/layout';
import { Dashboard } from '@/app/(dashboard)/dashboard';
import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/')({
  component: DashboardRoute,
});

function DashboardRoute() {
  return (
    <DashboardLayout>
      <Dashboard />
    </DashboardLayout>
  );
}
