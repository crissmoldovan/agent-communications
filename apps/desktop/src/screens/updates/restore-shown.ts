/**
 * Whether Settings › Updates › Backups offers Restore… (design 2026-11-20-backups-before-updates §5). The owner,
 * 2026-11-20: backups ship now, Restore later. Off, no row offers Restore…, the copy kept before a restore is not listed,
 * and nothing on the screen mentions restoring; its confirm, its steps and what it says after are built and tested with
 * this on. Turning Restore on is this one line.
 */
export const RESTORE_SHOWN: boolean = false;
