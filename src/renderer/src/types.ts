import type { Diagnostic, DownloadMode, ProjectState } from '../../shared/types';

export interface OpenFile {
  rel: string;
  content: string;
  saved: string;
  language: string;
}

export type BottomTab = 'build' | 'problems' | 'download';

export interface ToastMsg {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
}

export interface ProgressState {
  mode: DownloadMode;
  stage: string;
  percent: number;
  message: string;
}

export interface JumpTarget {
  rel: string;
  line: number;
  column?: number;
  nonce: number;
}

export const api = window.minikeil;

export function errText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^Error:\s*/i, '');
}

export function baseName(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || p;
}

export function countDiagnostics(list: Diagnostic[]): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  for (const d of list) {
    if (d.severity === 'error') errors++;
    else if (d.severity === 'warning') warnings++;
  }
  return { errors, warnings };
}

export function fileBadge(rel: string): { text: string; cls: string } {
  const lower = rel.toLowerCase();
  if (lower.endsWith('.c')) return { text: 'C', cls: 'badge-c' };
  if (lower.endsWith('.h')) return { text: 'H', cls: 'badge-h' };
  if (/\.(s|asm)$/.test(lower)) return { text: 'S', cls: 'badge-s' };
  if (lower.endsWith('.ld')) return { text: 'LD', cls: 'badge-ld' };
  return { text: 'F', cls: 'badge-f' };
}

export type { ProjectState };

export interface DeviceInfo {
  id: string;
  flashKb: number;
  ramKb: number;
  pageKb: number;
  density: string;
  flashBase: number;
  ramBase: number;
}
