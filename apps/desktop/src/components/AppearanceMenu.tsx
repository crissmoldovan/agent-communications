import { type FontName, useTheme } from '@cueplusplus/ui/system';
import { type AppTheme, LOOKS, rememberSoftFace, softFace } from '../theme.ts';

/**
 * The look and how it is picked, for Settings → Appearance, its one place since 2026-11-13 (the owner: the sidebar's
 * menu was one too many): a
 * theme is picked with its look (`theme.ts`, `LOOKS`), so soft brings its set, pairing and pack, and cue and terminal
 * put theirs back; under soft, the typeface chosen is remembered apart from the theme.
 */
export function useAppearance() {
  const { theme, setTheme, setStyleSet, font, setFont, setPaint, density, setDensity, mode, setMode } = useTheme();
  const pickTheme = (name: AppTheme) => {
    const look = LOOKS[name];
    setTheme(name);
    setStyleSet(look.styleSet);
    setFont(name === 'soft' ? softFace() : look.font);
    setPaint(look.paint);
  };
  const pickFace = (face: FontName) => {
    rememberSoftFace(face);
    setFont(face);
  };
  return { theme, font, density, mode, pickTheme, pickFace, setDensity, setMode };
}
