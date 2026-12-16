import { useEffect } from 'react';
import { Outlet } from 'react-router';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useBackendInvalidation } from '@/backend/queries';
import { useLibraryLifecycle } from '@/backend/library';
import { useExportQueue } from '@/stores/exportQueue';
import { useApplyTheme } from '@/design/theme';
import { CommandPalette } from './CommandPalette';
import { Sidebar } from './Sidebar';
import { TitleBar } from './TitleBar';

/** Sidebar on the left; title bar and the current page on the right. */
export function AppShell() {
  useApplyTheme();
  useBackendInvalidation();
  useLibraryLifecycle();
  useEffect(() => { useExportQueue.getState().load(); }, []);
  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-full">
        <Sidebar />
        <div className="flex min-w-0 flex-1 flex-col bg-background">
          <TitleBar />
          <main className="min-h-0 flex-1">
            <Outlet />
          </main>
        </div>
      </div>
      <CommandPalette />
      <Toaster position="bottom-right" />
    </TooltipProvider>
  );
}
