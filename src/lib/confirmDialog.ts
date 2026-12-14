/**
 * Options for an in-app confirmation prompt, shown as an iOS alert via
 * confirmAlert in native/src/lib/program.ts.
 */
export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Styles the confirm action as destructive. */
  destructive?: boolean;
}
