import { lazy, Suspense } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { Settings } from 'lucide-react';
import { queryClient } from '@/backend/queries';
import { AppShell } from '@/components/shell/AppShell';
import { PlaceholderPage } from '@/features/placeholder';
import { DataPage } from '@/features/data/DataPage';
import { TelemetryPage } from '@/features/telemetry/TelemetryPage';
import { VideoPage } from '@/features/video/VideoPage';

const DesignGallery = lazy(() =>
  import('@/features/design/DesignGallery').then(m => ({ default: m.DesignGallery })),
);

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <HashRouter>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<Navigate to="/data" replace />} />
            <Route path="/data/*" element={<DataPage />} />
            <Route path="/telemetry/*" element={<TelemetryPage />} />
            <Route path="/video/*" element={<VideoPage />} />
            <Route path="/settings/*" element={<PlaceholderPage page="settings" icon={Settings} />} />
            {import.meta.env.DEV && (
              <Route path="/design" element={<Suspense><DesignGallery /></Suspense>} />
            )}
            <Route path="*" element={<Navigate to="/data" replace />} />
          </Route>
        </Routes>
      </HashRouter>
    </QueryClientProvider>
  );
}
