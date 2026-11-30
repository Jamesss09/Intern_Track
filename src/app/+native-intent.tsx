import { normalizeAuthDeepLink } from '@/utils/authDeepLink';

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  return normalizeAuthDeepLink(path);
}
