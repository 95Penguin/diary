import { useEffect, useState } from 'react';

import { AppDialog } from '@/components/app-dialog';

export type AppDialogRequest = {
  title: string;
  message?: string;
  actions?: { label: string; value: string; tone?: 'primary' | 'danger' | 'neutral' }[];
};

type PendingDialog = AppDialogRequest & { resolve: (value: string | null) => void };

type DialogListener = (dialog: PendingDialog | null) => void;
const queue: PendingDialog[] = [];
let listener: DialogListener | null = null;
let active: PendingDialog | null = null;

function publishNext() {
  if (active || !listener) return;
  active = queue.shift() ?? null;
  listener(active);
}

export function showAppDialog(request: AppDialogRequest) {
  return new Promise<string | null>((resolve) => {
    queue.push({ ...request, resolve });
    publishNext();
  });
}

function subscribe(host: DialogListener) {
  listener = host;
  if (active) host(active);
  else publishNext();
  return () => {
    if (listener !== host) return;
    listener = null;
    // Database recovery may replace the whole screen tree. Cancel its
    // outstanding requests just like dismissing them with the back button.
    active?.resolve(null);
    active = null;
    for (const pending of queue.splice(0)) pending.resolve(null);
  };
}

function completeDialog(host: DialogListener, dialog: PendingDialog | null, value: string | null) {
  // A delayed native close or press belongs to the dialog that rendered it.
  if (!dialog || dialog !== active || listener !== host) return;
  active = null;
  host(null);
  dialog.resolve(value);
  requestAnimationFrame(publishNext);
}

export function AppDialogHost() {
  const [dialog, setDialog] = useState<PendingDialog | null>(null);
  useEffect(() => subscribe(setDialog), []);

  function finish(value: string | null) {
    completeDialog(setDialog, dialog, value);
  }

  const actions = dialog?.actions ?? [{ label: '知道了', value: 'ok', tone: 'primary' as const }];
  return <AppDialog
    visible={Boolean(dialog)}
    title={dialog?.title ?? ''}
    message={dialog?.message}
    onClose={() => finish(null)}
    actions={actions.map((action) => ({
      label: action.label,
      tone: action.tone,
      onPress: () => finish(action.value),
    }))}
  />;
}
