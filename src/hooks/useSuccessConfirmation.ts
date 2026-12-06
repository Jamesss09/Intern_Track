import { useState } from 'react';
import type { Confirmation } from '@/components/SuccessConfirmation';

export function useSuccessConfirmation() {
  const [confirmation, confirmSuccess] = useState<Confirmation | null>(null);
  const dismissConfirmation = () => {
    confirmSuccess(null);
    confirmation?.onDone?.();
  };
  return { confirmation, confirmSuccess, dismissConfirmation };
}
