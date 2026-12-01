import { Suspense } from 'react';
import { Skeleton } from '@/components/ui/skeleton.tsx';
import { useHotkey } from '@/lib/hotkeys.ts';
import { IssueDetailsView } from './issue-details.tsx';

/** Issue details as a right-side drawer; Escape and outside mousedown close it. */
export function IssueDrawer({
  issueKey,
  onOpen,
  onClose,
}: {
  issueKey: string;
  onOpen: (key: string) => void;
  onClose: () => void;
}) {
  useHotkey('escape', onClose);
  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/20"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="h-full w-full max-w-4xl overflow-y-auto border-l bg-background p-6 shadow-xl"
        role="dialog"
        aria-label={issueKey}
      >
        <Suspense
          fallback={
            <div className="mx-auto grid w-full max-w-4xl gap-6" aria-hidden>
              <Skeleton className="h-5 w-1/4" />
              <Skeleton className="h-8 w-2/3" />
              <div className="flex gap-2">
                <Skeleton className="h-7 w-24" />
                <Skeleton className="h-7 w-24" />
                <Skeleton className="h-7 w-24" />
              </div>
              <Skeleton className="h-40" />
            </div>
          }
        >
          <IssueDetailsView issueKey={issueKey} onOpen={onOpen} onClose={onClose} />
        </Suspense>
      </div>
    </div>
  );
}
