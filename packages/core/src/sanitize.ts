import render from 'dom-serializer';
import { type AnyNode, type ChildNode, type Element, isComment, isTag, isText } from 'domhandler';
import { convert } from 'html-to-text';
import { parseDocument } from 'htmlparser2';
import { stripInvisible } from './chars.ts';

/**
 * Email HTML is attacker-controlled. Before any of it becomes text a model reads, this removes what a human reading
 * the message in a mail client would not see — the channel used by hidden-text prompt injection (e.g. zero-size or
 * white-on-white instructions aimed at an assistant summarising the mail) — and reports what it removed, because
 * hidden text is itself a phishing signal.
 */

const DROP_TAGS = new Set([
  'script',
  'style',
  'head',
  'title',
  'template',
  'noscript',
  'iframe',
  'object',
  'embed',
  'meta',
  'link',
  'base',
  'form',
  'input',
  'button',
  'select',
  'textarea',
  'svg',
  'math',
  /*
   * The rest of the WHATWG rendering spec's `display: none` list that can carry text.
   *
   * Every one of these reached the model while no mail client shows it to a person — the exact channel this file
   * exists to close. `<noembed>` and `<noframes>` are fallbacks for features every client has; a `<datalist>` holds
   * suggestions for an input and is never drawn; `<rp>` is the parenthesis a browser without ruby support would
   * show, and every current one has it. The spec's other entries (`area`, `param`, `basefont`) are void elements
   * with no text of their own.
   */
  'noembed',
  'noframes',
  'datalist',
  'rp',
]);

const URL_SHORTENERS = new Set([
  'bit.ly',
  'tinyurl.com',
  't.co',
  'goo.gl',
  'ow.ly',
  'is.gd',
  'buff.ly',
  'rebrand.ly',
  'cutt.ly',
  'shorturl.at',
  'rb.gy',
  't.ly',
  'lnkd.in',
  's.id',
  'tiny.cc',
]);

export type LinkFlag = 'text-domain-mismatch' | 'punycode' | 'ip-literal' | 'shortener' | 'non-http' | 'unparseable';

export interface SanitizedLink {
  text: string;
  domain: string | null;
  flags: LinkFlag[];
}

export interface SanitizeReport {
  /** Elements removed because a reader would not see them (hidden by style, attribute or stylesheet). */
  hiddenElements: number;
  /** Characters of text inside those elements. */
  hiddenChars: number;
  /** Elements whose text colour matches their background colour — flagged, not removed. */
  sameColorElements: number;
  /** Zero-width, bidi-control and Unicode tag characters stripped from the text. */
  invisibleCharsRemoved: number;
  /**
   * Chat-template control tokens and role markers that were defused.
   *
   * Computed and then thrown away, which was the opposite of how hidden text and unreadable CSS rules are handled
   * two functions over: a message that tried a template injection was quietly disarmed and nobody was told. Not
   * zero means somebody was trying.
   */
  tokensNeutralised: number;
  links: SanitizedLink[];
  imagesNotLoaded: number;
  /**
   * Hiding rules in a stylesheet that this parser could not apply to any element.
   *
   * Not zero means some text a mail client would have hidden is still in `text`. It is reported rather than guessed
   * at, because the two ways of guessing are both bad: applying such a rule to every element of a tag would gut a
   * legitimate message, and ignoring it silently is how hidden text reaches a model unannounced.
   */
  unreadableHidingRules: number;
}

export interface SanitizedText {
  text: string;
  report: SanitizeReport;
}

function emptyReport(): SanitizeReport {
  return {
    hiddenElements: 0,
    unreadableHidingRules: 0,
    hiddenChars: 0,
    sameColorElements: 0,
    invisibleCharsRemoved: 0,
    tokensNeutralised: 0,
    links: [],
    imagesNotLoaded: 0,
  };
}

/** Parses an inline `style` attribute into lower-cased property → value. */
function parseStyle(style: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!style) return map;
  for (const declaration of style.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration
      .slice(colon + 1)
      .trim()
      .toLowerCase()
      .replace(/\s*!important$/, '');
    if (property) map.set(property, value);
  }
  return map;
}

/**
 * A nominal mail-reading viewport, so lengths in viewport units can be compared with the thresholds above. The exact
 * size does not matter: `left:-200vw` is off-screen at any plausible width, and `width:0vw` is nothing wide at every
 * width. What matters is that these units are understood at all — unparsed, they read as "no length", and an element
 * pushed off-screen with them would have been treated as visible.
 */
const VIEWPORT_WIDTH_PX = 1000;
const VIEWPORT_HEIGHT_PX = 800;
/** A percentage font size is relative to the parent's, which starts at the usual 16px default. */
const FONT_SIZE_BASIS_PX = 16;

/**
 * A percentage means different things in different properties: of the parent's font size for `font-size`, of the
 * containing block for `left`, `text-indent` and the rest. One factor cannot serve both — scaling a layout
 * percentage by the font-size basis made `text-indent:-200%` read as −32px, which is not off-screen, and the text
 * hidden that way reached the reader.
 */
function numeric(value: string | undefined, percentBasis: number = VIEWPORT_WIDTH_PX): number | null {
  if (value === undefined) return null;
  // `calc()` first, and for the same reason it was handled for opacity: `font-size: calc(0px)` and
  // `text-indent: calc(-9999px)` hide text in every mail client, and a parser that gives up on the expression
  // reads them as "no size given" and keeps the element. Fixing one property and not the rest left the same
  // bypass standing behind a different declaration.
  const resolved = resolveCalc(value.trim(), percentBasis);
  const match = /^(-?\d*\.?\d+)\s*(px|pt|pc|in|cm|mm|q|em|rem|ex|ch|%|vw|vh|vmin|vmax)?$/i.exec(resolved);
  if (!match) return null;
  const amount = Number(match[1]);
  switch ((match[2] ?? '').toLowerCase()) {
    case 'pt':
      return amount * (4 / 3);
    case 'pc':
      return amount * 16;
    case 'in':
      return amount * 96;
    case 'cm':
      return amount * 37.8;
    case 'mm':
      return amount * 3.78;
    case 'q':
      return amount * 0.945;
    case 'em':
    case 'rem':
      return amount * 16;
    case 'ex':
      return amount * 8;
    case 'ch':
      return amount * 8;
    case '%':
      return (amount * percentBasis) / 100;
    case 'vw':
      return (amount * VIEWPORT_WIDTH_PX) / 100;
    case 'vh':
      return (amount * VIEWPORT_HEIGHT_PX) / 100;
    case 'vmin':
      return (amount * Math.min(VIEWPORT_WIDTH_PX, VIEWPORT_HEIGHT_PX)) / 100;
    case 'vmax':
      return (amount * Math.max(VIEWPORT_WIDTH_PX, VIEWPORT_HEIGHT_PX)) / 100;
    default:
      return amount;
  }
}

/**
 * An alpha or opacity value as a number in 0–1: `0`, `0%`, `.04`, or a `calc()` this can evaluate.
 *
 * `Number('0%')` is `NaN`, which read as "not transparent" and let `opacity: 0%` — valid in every Chromium-based
 * mail client — hide text the sanitiser then handed to the model. `calc()` was the same gap wearing an expression:
 * anything unevaluated defaulted to opaque, so `calc(0 * 1)` hid text invisibly. Simple arithmetic is evaluated
 * here; anything more complicated still reads as opaque, because guessing the other way removes text a reader can
 * see.
 */
export function alphaValue(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const value = raw.trim().toLowerCase();
  if (!value) return null;
  const calc = /^calc\((.*)\)$/.exec(value);
  if (calc) {
    const evaluated = evaluateSimpleCalc(calc[1] ?? '');
    return evaluated;
  }
  if (value.endsWith('%')) {
    const percent = Number(value.slice(0, -1));
    return Number.isFinite(percent) ? percent / 100 : null;
  }
  const plain = Number(value);
  return Number.isFinite(plain) ? plain : null;
}

/** `0.5 * 0`, `100% - 100%`, `1/4` — two operands and one operator, which is what mail actually contains. */
function evaluateSimpleCalc(expression: string): number | null {
  const parsed = /^\s*([\d.]+%?)\s*([-+*/])\s*([\d.]+%?)\s*$/.exec(expression.trim());
  if (!parsed) {
    const single = /^\s*([\d.]+%?)\s*$/.exec(expression.trim());
    return single ? alphaValue(single[1]) : null;
  }
  const left = alphaValue(parsed[1]);
  const right = alphaValue(parsed[3]);
  if (left === null || right === null) return null;
  switch (parsed[2]) {
    case '+':
      return left + right;
    case '-':
      return left - right;
    case '*':
      return left * right;
    case '/':
      return right === 0 ? null : left / right;
    default:
      return null;
  }
}

/** The properties whose value decides whether an element is seen at all. */
const HIDING_PROPERTIES = [
  'display',
  'visibility',
  'opacity',
  'font-size',
  'color',
  '-webkit-text-fill-color',
  'width',
  'height',
  'max-width',
  'max-height',
  'clip',
  'clip-path',
  'text-indent',
  'transform',
  'position',
  'left',
  'top',
  'right',
  'bottom',
  'margin-left',
  'margin-top',
] as const;

/**
 * Whether a declaration hides the element through a custom property this cannot resolve.
 *
 * `<style>:root{--h:none}</style><div style="display:var(--h)">…</div>` renders as hidden in Gmail, Outlook 365 and
 * Apple Mail, and read as a plain string `display: var(--h)` is simply not `none` — so the element was kept and the
 * text inside it reached the model with nothing said. Resolving custom properties would mean implementing the
 * cascade; counting them does not, and it turns a silent miss into a number the reader can see.
 */
export function usesUnresolvedVariable(style: Map<string, string>): boolean {
  return HIDING_PROPERTIES.some((property) => /var\(/i.test(style.get(property) ?? ''));
}

/**
 * Evaluates a `calc()` simple enough to be sure of, and hands back a plain length for `numeric` to read.
 *
 * Two operands and one operator, both in the same unit — which is what mail actually contains. Anything else is
 * returned unchanged, so it falls through to the ordinary parse and, failing that, reads as "no value", which
 * keeps the element. Guessing in the other direction removes text a reader can see.
 */
function resolveCalc(value: string, percentBasis: number): string {
  const calc = /^calc\(([^()]*)\)$/i.exec(value);
  if (!calc) return value;
  const body = (calc[1] ?? '').trim();
  const single = /^(-?\d*\.?\d+)\s*([a-z%]*)$/i.exec(body);
  if (single) return body;
  const pair = /^(-?\d*\.?\d+)\s*([a-z%]*)\s*([-+*/])\s*(-?\d*\.?\d+)\s*([a-z%]*)$/i.exec(body);
  if (!pair) return value;
  const [, leftAmount, leftUnit, operator, rightAmount, rightUnit] = pair;
  const left = numeric(`${leftAmount}${leftUnit}`, percentBasis);
  const right = numeric(`${rightAmount}${rightUnit}`, percentBasis);
  if (left === null || right === null) return value;
  switch (operator) {
    case '+':
      return `${left + right}px`;
    case '-':
      return `${left - right}px`;
    case '*':
      // A multiplication has one unitless side in valid CSS; either way the pixel product is what matters here.
      return `${(leftUnit ? left : Number(leftAmount)) * (rightUnit ? right : Number(rightAmount))}px`;
    case '/':
      return Number(rightAmount) === 0 ? value : `${left / Number(rightAmount)}px`;
    default:
      return value;
  }
}

/** True when a set of declarations hides the element from a human reader. */
export function hidesContent(style: Map<string, string>): boolean {
  const display = style.get('display');
  if (display === 'none') return true;
  const visibility = style.get('visibility');
  if (visibility === 'hidden' || visibility === 'collapse') return true;
  if (style.get('mso-hide') === 'all') return true;
  // `content-visibility: hidden` skips the element's contents entirely in Chromium — which is Gmail's web client
  // and Apple Mail — and is not a variation on `display` or `visibility`, so neither check above sees it.
  if (style.get('content-visibility') === 'hidden') return true;
  // `filter: opacity(0)` is the same erasure as `opacity: 0` wearing a function. The filter chain can hold several
  // things; only the opacity one is read, because a blur or a brightness is a matter of degree and this is not.
  for (const filter of [style.get('filter'), style.get('-webkit-filter')]) {
    const amount = /opacity\(\s*([^)]*)\)/i.exec(filter ?? '');
    const value = amount ? alphaValue(amount[1] ?? '') : null;
    if (value !== null && value <= 0.05) return true;
  }
  const opacity = alphaValue(style.get('opacity'));
  if (opacity !== null && opacity <= 0.05) return true;
  const fontSize = numeric(style.get('font-size'), FONT_SIZE_BASIS_PX);
  if (fontSize !== null && fontSize <= 1) return true;
  // Invisible text: `transparent`, an alpha of zero in rgba()/hsla()/#RRGGBBAA, or a fill colour that erases it.
  if (isInvisibleColor(style.get('color')) || isInvisibleColor(style.get('-webkit-text-fill-color'))) return true;
  // Overflow is clipped per axis: a zero-width box needs `overflow-x` (or the shorthand) to hide its text, a
  // zero-height one needs `overflow-y`. Checking only the shorthand and the y axis let `overflow-x` through.
  const overflow = style.get('overflow') ?? '';
  // `clip` as well as `hidden`: CSS Overflow 3 added it, Chromium-based Gmail and Apple Mail both honour it, and
  // it clips exactly the same content — so matching only `hidden` left `height:0; overflow-y:clip` as a way to
  // hide text that the sanitiser then handed over with nothing said.
  const clips = (value: string) => /\b(hidden|clip)\b/.test(value);
  const hiddenAcross = (axis: 'x' | 'y'): boolean => clips(overflow) || clips(style.get(`overflow-${axis}`) ?? '');
  for (const dimension of ['max-height', 'height', 'max-width', 'width']) {
    const vertical = dimension.endsWith('height');
    const size = numeric(style.get(dimension), vertical ? VIEWPORT_HEIGHT_PX : VIEWPORT_WIDTH_PX);
    if (size !== null && size <= 1 && hiddenAcross(vertical ? 'y' : 'x')) return true;
  }
  const clip = style.get('clip') ?? '';
  if (/rect\(\s*0(px)?[\s,]+0(px)?[\s,]+0(px)?[\s,]+0(px)?\s*\)/.test(clip)) return true;
  const clipPath = style.get('clip-path') ?? '';
  if (/inset\(\s*(50|100)%/.test(clipPath) || /circle\(\s*0/.test(clipPath)) return true;
  // `polygon(0 0, 0 0, 0 0)` and the like: a shape with no area shows nothing.
  if (/ellipse\(\s*0(?:px|%|em|rem)?[\s,]/.test(clipPath) || /ellipse\(\s*0(?:px|%|em|rem)?\s*\)/.test(clipPath)) {
    return true;
  }
  const polygon = /polygon\(([^)]*)\)/.exec(clipPath);
  if (polygon && /^[\s,]*(?:0(?:px|%|em|rem)?[\s,]+0(?:px|%|em|rem)?[\s,]*)+$/.test(polygon[1] ?? 'x')) return true;
  if (offScreen(numeric(style.get('text-indent')))) return true;
  // All four sides, and the shorthand. Only `margin-left` and `margin-top` were read, so `margin-right:-9999px` and
  // `margin:-9999px` pushed content off the screen without being seen — the same idea one property along.
  for (const side of ['margin-left', 'margin-top', 'margin-right', 'margin-bottom']) {
    const vertical = side.endsWith('top') || side.endsWith('bottom');
    if (offScreen(numeric(style.get(side), vertical ? VIEWPORT_HEIGHT_PX : VIEWPORT_WIDTH_PX))) return true;
  }
  if (shorthandOffScreen(style.get('margin'))) return true;

  const position = style.get('position');
  // `sticky` as well: it positions against a scroll container, and a large offset moves content out of view there
  // exactly as it does under `absolute`.
  if (position === 'absolute' || position === 'fixed' || position === 'relative' || position === 'sticky') {
    // Far in either direction: a large positive left/top pushes content past the right or bottom edge just as a
    // large negative one pushes it past the left or top, and the same holds for right/bottom mirrored.
    for (const side of ['left', 'top', 'right', 'bottom']) {
      const vertical = side === 'top' || side === 'bottom';
      if (offScreen(numeric(style.get(side), vertical ? VIEWPORT_HEIGHT_PX : VIEWPORT_WIDTH_PX))) return true;
    }
    // `inset` sets all four at once, and setting all four is exactly how somebody writes this in one line.
    if (shorthandOffScreen(style.get('inset'))) return true;
  }

  // The individual transform properties, which are not the `transform` property and are not covered by reading it.
  // `scale: 0` and `translate: -9999px` are CSS Transforms 2, shipped in every Chromium-based client.
  const standaloneScale = style.get('scale');
  if (standaloneScale !== undefined && /^\s*0(\.0+)?(\s|$)/.test(standaloneScale)) return true;
  if (shorthandOffScreen(style.get('translate'))) return true;
  const transform = style.get('transform') ?? '';
  if (/scale[xy]?\(\s*0(\.0+)?\s*[,)]/.test(transform)) return true;
  // `[^)]*` stops at the first `)`, which is inside the argument when it is a `calc()` — so `translateX(calc(-9999px))`
  // yielded `calc(-9999px` and parsed as nothing. Balanced to one level, which is as deep as a transform goes.
  for (const match of transform.matchAll(/translate[xy3d]*\(((?:[^()]|\([^()]*\))*)\)/g)) {
    if ((match[1] ?? '').split(',').some((part) => offScreen(numeric(part)))) return true;
  }
  // `matrix(a, b, c, d, tx, ty)` and `matrix3d(…)` translate through their last values, which is the same journey
  // off the screen written in the form a design tool emits.
  for (const match of transform.matchAll(/matrix3?d?\(([^)]*)\)/g)) {
    const parts = (match[1] ?? '').split(',').map((part) => part.trim());
    const translations = parts.length >= 16 ? parts.slice(12, 14) : parts.slice(4, 6);
    if (translations.some((part) => offScreen(numeric(part)))) return true;
    // A zero scale in either form shows nothing, just as `scale(0)` does.
    const scales = parts.length >= 16 ? [parts[0], parts[5]] : [parts[0], parts[3]];
    if (scales.every((part) => part !== undefined && Number(part) === 0)) return true;
  }
  return false;
}

/** Any component of a shorthand — `margin: 0 -9999px`, `inset: -9999px`, `translate: -9999px 0` — off the screen. */
function shorthandOffScreen(value: string | undefined): boolean {
  if (value === undefined) return false;
  const parts = value.trim().split(/\s+/).filter(Boolean);
  // A shorthand's first value is vertical for `margin`/`inset` and horizontal for `translate`; both bases are
  // checked, because being wrong in the lenient direction here is how the check gets missed.
  return parts.some(
    (part) => offScreen(numeric(part, VIEWPORT_WIDTH_PX)) && offScreen(numeric(part, VIEWPORT_HEIGHT_PX)),
  );
}

/** How far content must be pushed before no mail client shows it: past the start edge, or past the far edge. */
const OFF_SCREEN_BEFORE = 500;
const OFF_SCREEN_AFTER = 2000;

function offScreen(offset: number | null): boolean {
  return offset !== null && (offset <= -OFF_SCREEN_BEFORE || offset >= OFF_SCREEN_AFTER);
}

/** The alpha of a colour, or 1 when it carries none. Anything unparseable reads as opaque rather than as hidden. */
export function colorAlpha(value: string | undefined): number {
  if (!value) return 1;
  const text = value.trim().toLowerCase();
  if (text === 'transparent') return 0;
  // Every functional colour syntax that can carry an alpha, including CSS Level 4's `color()` family. The inner text
  // is taken to the last `)`, so a nested `calc(...)` does not cut the match short.
  const functional = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(([\s\S]*)\)$/.exec(text);
  if (functional) {
    const inner = (functional[1] ?? '').trim();
    // Both syntaxes: the comma form `rgba(0, 0, 0, 0)` and the modern slash form `rgb(0 0 0 / 0%)`.
    // The alpha follows the last top-level slash: `color(display-p3 0 0 0 / 0)`, `rgb(0 0 0 / calc(1 - 1))`.
    const slash = lastTopLevelSlash(inner);
    const alpha = slash >= 0 ? inner.slice(slash + 1).trim() : inner.split(',').map((part) => part.trim())[3];
    if (alpha === undefined || alpha === '') return 1;
    // Through the same reader the `opacity` property uses, so `rgba(0,0,0,calc(0))` and `rgb(0 0 0 / 0%)` are read
    // the same way. Anything it cannot evaluate still reads as opaque.
    const amount = alphaValue(alpha);
    return amount === null ? 1 : amount;
  }
  const hex = /^#([0-9a-f]{4}|[0-9a-f]{8})$/.exec(text);
  if (hex) {
    const digits = hex[1] ?? '';
    const alpha = digits.length === 4 ? digits.slice(3).repeat(2) : digits.slice(6);
    return Number.parseInt(alpha, 16) / 255;
  }
  return 1;
}

/** The last `/` that is not inside parentheses, or -1. */
function lastTopLevelSlash(value: string): number {
  let depth = 0;
  let found = -1;
  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    if (character === '(') depth++;
    else if (character === ')') depth--;
    else if (character === '/' && depth === 0) found = index;
  }
  return found;
}

/** True when text in this colour cannot be seen at all — the same bar as `opacity`. */
function isInvisibleColor(value: string | undefined): boolean {
  return value !== undefined && colorAlpha(value) <= 0.05;
}

/**
 * The CSS named colours that matter here: the near-whites and near-blacks people use to hide text against a
 * background. Not the full list of 148 — a colour nobody writes text in cannot hide it.
 */
const NAMED_COLORS: Record<string, string> = {
  white: '#ffffff',
  snow: '#fffafa',
  ivory: '#fffff0',
  ghostwhite: '#f8f8ff',
  floralwhite: '#fffaf0',
  seashell: '#fff5ee',
  whitesmoke: '#f5f5f5',
  aliceblue: '#f0f8ff',
  mintcream: '#f5fffa',
  azure: '#f0ffff',
  honeydew: '#f0fff0',
  linen: '#faf0e6',
  oldlace: '#fdf5e6',
  beige: '#f5f5dc',
  lavenderblush: '#fff0f5',
  cornsilk: '#fff8dc',
  // The rest of the CSS named colours. Same-colour-on-same-colour is flagged rather than removed, so the cost of a
  // name missing from this table is a warning the reader never sees — `cornsilk` on `cornsilk` reading as ordinary
  // text. The list is finite; carrying it is cheaper than explaining which names are covered.
  aqua: '#00ffff',
  aquamarine: '#7fffd4',
  bisque: '#ffe4c4',
  blanchedalmond: '#ffebcd',
  blue: '#0000ff',
  chartreuse: '#7fff00',
  coral: '#ff7f50',
  cyan: '#00ffff',
  darkgray: '#a9a9a9',
  darkgrey: '#a9a9a9',
  fuchsia: '#ff00ff',
  gainsboro: '#dcdcdc',
  gold: '#ffd700',
  gray: '#808080',
  green: '#008000',
  grey: '#808080',
  khaki: '#f0e68c',
  lavender: '#e6e6fa',
  lemonchiffon: '#fffacd',
  lightcyan: '#e0ffff',
  lightgoldenrodyellow: '#fafad2',
  lightgray: '#d3d3d3',
  lightgrey: '#d3d3d3',
  lightpink: '#ffb6c1',
  lightskyblue: '#87cefa',
  lightsteelblue: '#b0c4de',
  lightyellow: '#ffffe0',
  lime: '#00ff00',
  magenta: '#ff00ff',
  mistyrose: '#ffe4e1',
  moccasin: '#ffe4b5',
  navajowhite: '#ffdead',
  orange: '#ffa500',
  orchid: '#da70d6',
  palegoldenrod: '#eee8aa',
  paleturquoise: '#afeeee',
  papayawhip: '#ffefd5',
  peachpuff: '#ffdab9',
  pink: '#ffc0cb',
  plum: '#dda0dd',
  powderblue: '#b0e0e6',
  red: '#ff0000',
  silver: '#c0c0c0',
  skyblue: '#87ceeb',
  thistle: '#d8bfd8',
  wheat: '#f5deb3',
  yellow: '#ffff00',
  black: '#000000',
  transparent: '#00000000',
};

function normaliseColor(value: string | undefined): string | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(v);
  if (rgb) {
    return `#${[rgb[1], rgb[2], rgb[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
  }
  return NAMED_COLORS[v] ?? null;
}

/**
 * A rule that hides whatever it matches. `classes` must all be present, which is what makes `.a.b` different from
 * `.a` — the first hides only elements carrying both.
 */
interface HidingRule {
  tag: string | null;
  id: string | null;
  classes: string[];
  /** `[data-x]`, `[data-x="y"]`, `[class~="y"]` and the other comparisons CSS allows. */
  attributes: Array<{ name: string; operator: string; value: string }>;
}

interface StylesheetRules {
  rules: HidingRule[];
  /** Hiding rules whose selector this parser could not turn into a match. */
  unreadable: number;
}

/** A rule that only applies while the reader is doing something hides nothing in a message they simply open. */
const INTERACTION_PSEUDO = /:(?:hover|focus(?:-within|-visible)?|active|visited|target|checked)\b/;

/**
 * Removes pseudo-classes and pseudo-elements from a compound selector, brackets balanced.
 *
 * `:not(.a:has(> .b))` nests, so the argument is skipped by counting parentheses rather than by a regex, which
 * would stop at the first `)` and leave `)` behind for the compound walker to choke on.
 */
function stripPseudo(compound: string): string {
  let out = '';
  let index = 0;
  while (index < compound.length) {
    if (compound[index] !== ':') {
      out += compound[index];
      index++;
      continue;
    }
    index++;
    if (compound[index] === ':') index++; // a pseudo-element, `::before`
    while (index < compound.length && /[\w-]/.test(compound[index] ?? '')) index++;
    if (compound[index] === '(') {
      let depth = 0;
      do {
        if (compound[index] === '(') depth++;
        else if (compound[index] === ')') depth--;
        index++;
      } while (index < compound.length && depth > 0);
    }
  }
  return out;
}

/**
 * The part of a selector that says which element is hidden: the last compound, after any combinator. In
 * `.wrapper > .secret`, `.wrapper` is context and `.secret` is what disappears — marking both would remove content
 * the reader can see.
 */
export function parseHidingSelector(selector: string): HidingRule | null {
  const cleaned = selector.trim().toLowerCase();
  if (!cleaned || INTERACTION_PSEUDO.test(cleaned)) return null;
  // Pseudo-classes come off before the selector is split on its combinators, because their arguments contain
  // combinator characters: `:nth-child(2n+1)` split on `+` leaves `1)` as the subject, which parses as nothing.
  const withoutPseudo = stripPseudo(cleaned);
  const hadPseudo = withoutPseudo !== cleaned;
  const subject = withoutPseudo
    .split(/[\s>+~]+/)
    .filter(Boolean)
    .at(-1);
  if (!subject || subject === '*') return null;

  const rule: HidingRule = { tag: null, id: null, classes: [], attributes: [] };
  /**
   * Walk the compound: `div#id.a.b[attr]`.
   *
   * Structural pseudo-classes and pseudo-elements are **dropped rather than refused**, so long as what is left
   * still names something specific. `.inject:first-child{display:none}` is a rule Gmail and Outlook both apply, and
   * declining it because of the `:first-child` let the hidden text reach the model. Dropping the pseudo-class
   * widens the rule: it can hide an element CSS would have left visible, which costs a reader a line, where the
   * other direction costs them an undetected injection.
   *
   * What is *not* done is widen a compound that reduces to a bare tag. `p:not(.intro){display:none}` would become
   * "hide every paragraph", which destroys an ordinary message — so that one is declined and **counted**, and the
   * report says how many rules could not be read. Interaction pseudo-classes are refused above, because `:hover`
   * hides nothing when a message is opened.
   */
  /*
   * Each part is read where the walk stands and nowhere else: the pattern is sticky. Only its first alternative used
   * to be anchored, so a part it could not read sent it searching on through the rest of the compound for the next
   * `.class` or `[attribute]` — from every `[` of a long run with no `]`, which took time growing with the square of
   * the run (code scanning, js/polynomial-redos) — and the walk then stepped on by that match's length rather than to
   * its end. A part it cannot read now ends the walk, and the rule is counted as one it could not read, as a browser
   * drops a selector it cannot parse.
   *
   * A class or id may hold any character past ASCII, as CSS allows: `.é#x` hides `<p class="é" id="x">`. The old
   * walk read that one only by luck, when the stray step happened to land on `#x` again; read here, it is exact.
   */
  const pattern = /([a-z][\w\u0080-\uffff-]*)|\.([\w\u0080-\uffff-]+)|#([\w\u0080-\uffff-]+)|\[([^\]]*)\]/y;
  let first = true;
  while (pattern.lastIndex < subject.length) {
    const match = pattern.exec(subject);
    if (!match) return null;
    if (match[1] !== undefined) {
      if (!first) return null;
      rule.tag = match[1];
    } else if (match[2] !== undefined) {
      rule.classes.push(match[2]);
    } else if (match[3] !== undefined) {
      rule.id = match[3];
    } else if (match[4] !== undefined) {
      // No white space reaches here: the selector was split on it above, so `[a = "b"]` never arrives whole. The
      // pattern once allowed white space around each part anyway, which code scanning read as slow on a run of
      // spaces; for what can arrive, it reads the same without.
      const attribute = /^([\w-]+)(?:([~^$*|]?=)"?([^"\]]*)"?)?$/.exec(match[4]);
      if (!attribute?.[1]) return null;
      rule.attributes.push({
        name: attribute[1].toLowerCase(),
        operator: attribute[2] ?? '',
        value: attribute[3] ?? '',
      });
    }
    first = false;
  }
  const specific = Boolean(rule.id) || rule.classes.length > 0 || rule.attributes.length > 0;
  if (hadPseudo && !specific) return null;
  return specific || rule.tag ? rule : null;
}

/** Collects simple selectors (`.class`, `#id`, `tag`, `tag.class`) whose declarations hide content. */
/** At-rules whose body is ordinary rules that still apply when the message is opened. */
const NESTING_AT_RULES = /^@(media|supports|layer|container|scope|document)\b/i;

/**
 * If the next thing in the stylesheet from `from` ends with `;` rather than a block, before `to`, returns where it
 * ends; otherwise null.
 *
 * Quotes and brackets are tracked because a semicolon inside them is part of a value, not the end of a statement:
 * `@import url("a;b.css");` is one statement, and `@import "x"; .hide{display:none}` is two.
 */
function endOfStatement(css: string, from: number, to: number, steps: { count: number }): number | null {
  let quote: string | null = null;
  let depth = 0;
  let index = from;
  for (; index < to; index++) {
    const character = css[index];
    if (quote) {
      if (character === '\\') index++;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") quote = character;
    else if (character === '(' || character === '[') depth++;
    else if (character === ')' || character === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && character === '{') break;
    else if (depth === 0 && character === ';') {
      steps.count += index - from;
      return index + 1;
    }
  }
  steps.count += index - from;
  return null;
}

const SEMICOLON = 0x3b;
const OPEN_BRACE = 0x7b;
const DOUBLE_QUOTE = 0x22;
const SINGLE_QUOTE = 0x27;
const BACKSLASH = 0x5c;

/**
 * What `endOfStatement` answers from every position of a stylesheet at once, to its end: just past the `;` that ends
 * the statement starting there, or -1.
 *
 * Read from the end back, each position's answer follows from answers already known. A plain character or a closing
 * bracket with none open answers as the next position does; a quote answers as the position just past the string it
 * opens, and an opening bracket as the position just past the bracket that closes it — at which nothing is open, as at
 * a fresh start. Inside brackets, where a `;` or `{` ends nothing, the same holds for where the run closes.
 */
export function statementEnds(css: string): Int32Array {
  const length = css.length;
  const never = length + 1;
  // In a string quoted with `"` (or `'`), from each position: just past the quote that closes it, or `never`.
  const afterDouble = new Int32Array(length + 2).fill(never);
  const afterSingle = new Int32Array(length + 2).fill(never);
  // Inside brackets, from each position: just past the bracket that closes the innermost one open, or `never`.
  const afterBracket = new Int32Array(length + 2).fill(never);
  const ends = new Int32Array(length + 2).fill(-1);
  const past = (table: Int32Array, at: number, then: Int32Array, otherwise: number): number => {
    const next = table[at] ?? never;
    return next >= never ? otherwise : (then[next] ?? otherwise);
  };
  for (let index = length - 1; index >= 0; index--) {
    const code = css.charCodeAt(index);
    const opening = code === 0x28 || code === 0x5b;
    const closing = code === 0x29 || code === 0x5d;
    // A backslash in a string escapes the character after it.
    afterDouble[index] =
      code === BACKSLASH
        ? (afterDouble[index + 2] ?? never)
        : code === DOUBLE_QUOTE
          ? index + 1
          : (afterDouble[index + 1] ?? never);
    afterSingle[index] =
      code === BACKSLASH
        ? (afterSingle[index + 2] ?? never)
        : code === SINGLE_QUOTE
          ? index + 1
          : (afterSingle[index + 1] ?? never);
    afterBracket[index] = closing
      ? index + 1
      : opening
        ? past(afterBracket, index + 1, afterBracket, never)
        : code === DOUBLE_QUOTE
          ? past(afterDouble, index + 1, afterBracket, never)
          : code === SINGLE_QUOTE
            ? past(afterSingle, index + 1, afterBracket, never)
            : (afterBracket[index + 1] ?? never);
    ends[index] =
      code === SEMICOLON
        ? index + 1
        : code === OPEN_BRACE
          ? -1
          : opening
            ? past(afterBracket, index + 1, ends, -1)
            : code === DOUBLE_QUOTE
              ? past(afterDouble, index + 1, ends, -1)
              : code === SINGLE_QUOTE
                ? past(afterSingle, index + 1, ends, -1)
                : (ends[index + 1] ?? -1);
  }
  return ends;
}

/**
 * Where the statement starting at `from` ends, before `to`, or null: `endOfStatement`, read ahead from `from` while that
 * stays cheap, and from `statementEnds` once it is not.
 *
 * Read ahead each time, a bracket left open made the reading run to the end of the stylesheet, and the walk asks again
 * at every rule: a stylesheet of 40,000 rules that each leave one open took half a minute (time growing with the square
 * of its length). Once the reading has cost a few times the stylesheet's length, every answer is worked out at once,
 * which takes one pass back and a few numbers a character; an ordinary stylesheet never gets there.
 */
function statementEndsOf(css: string): (from: number, to: number) => number | null {
  let table: Int32Array | null = null;
  const steps = { count: 0 };
  const budget = 4 * css.length + 1024;
  return (from, to) => {
    if (table === null) {
      const end = endOfStatement(css, from, to, steps);
      if (steps.count > budget) table = statementEnds(css);
      return end;
    }
    // A statement that ends past `to` does not end before it: read from here alone, it reaches `to` and stops.
    const end = table[from] ?? -1;
    return end >= 0 && end <= to ? end : null;
  };
}

/**
 * Whether a media query applies **only** on paper, in which case what it hides is still visible on screen.
 *
 * `not print` is the trap: it reads as a print query and means the opposite — everything except print, which very
 * much includes the screen. So a negated query is never print-only, and neither is one that also names `screen`,
 * `all`, or a feature every medium has.
 */
function isPrintOnly(prelude: string): boolean {
  if (!/@media\b/i.test(prelude)) return false;
  const query = prelude.replace(/^\s*@media\s*/i, '');
  // Any comma-separated alternative that is not print-only makes the whole query apply somewhere else too.
  return query
    .split(',')
    .every((part) => /\bprint\b/i.test(part) && !/\bnot\b/i.test(part) && !/\b(screen|all|speech)\b/i.test(part));
}

/**
 * Walks a stylesheet rule by rule, descending into `@media` and friends.
 *
 * Splitting on `}` and skipping anything containing `@` — which is what this did — means every rule inside a
 * `@media screen` or `@supports` block is ignored, and text hidden by one of them reaches the reader. Only a
 * print-only block is genuinely irrelevant: what it hides is still visible on screen, which is where mail is read.
 */
export function eachStyleRule(
  css: string,
  visit: (selectors: string, declarations: string) => void,
  unreadable: { count: number } = { count: 0 },
): void {
  walkStyleRules(css, 0, css.length, statementEndsOf(css), visit, unreadable);
}

/** `eachStyleRule` for the part of `css` from `from` to `to`, as it would walk that part on its own. */
function walkStyleRules(
  css: string,
  from: number,
  to: number,
  endOf: (from: number, to: number) => number | null,
  visit: (selectors: string, declarations: string) => void,
  unreadable: { count: number },
): void {
  let index = from;
  while (index < to) {
    // Find where this rule's prelude ends. A `;` before the `{` ends a statement that has no block at all — `@import`,
    // `@charset`, `@namespace`, or a stray semicolon. Taking everything up to the next `{` instead would glue that
    // statement onto the selector that follows it, and the merged text starts with `@`, so a hiding rule after an
    // `@import` would be skipped as though it were an at-rule. A browser discards the statement and applies the rule.
    const statementEnd = endOf(index, to);
    if (statementEnd !== null) {
      // An `@import` pulls in a stylesheet this never fetches, and that stylesheet may hold the rule that hides
      // the injected text. Counted, for the same reason a selector we cannot read is counted: the reader is told
      // the sanitiser did not see everything. It is caught here rather than in the at-rule branch below, because
      // an `@import` ends in a semicolon and never reaches one.
      if (/^\s*@import\b/i.test(css.slice(index, statementEnd))) unreadable.count += 1;
      index = statementEnd;
      continue;
    }
    // The next `{` before `to`, looked for no further: a block nested in another is its own part.
    let open = index;
    while (open < to && css.charCodeAt(open) !== OPEN_BRACE) open++;
    if (open >= to) return;
    const prelude = css.slice(index, open).trim();

    // Braces inside a string are text, not structure: `.a::after{content:"}"}` would otherwise end the rule early
    // and leave the rest of the stylesheet — including whatever hides the injected text — parsed as garbage.
    let depth = 1;
    let cursor = open + 1;
    let quote: string | null = null;
    while (cursor < to && depth > 0) {
      const character = css[cursor];
      if (quote) {
        if (character === '\\') cursor++;
        else if (character === quote) quote = null;
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (character === '{') {
        depth++;
      } else if (character === '}') {
        depth--;
      }
      cursor++;
    }
    const bodyEnd = Math.max(open + 1, cursor - 1);

    if (prelude.startsWith('@')) {
      const printOnly = isPrintOnly(prelude);
      // Walked in place, as the body on its own would be: one reading of the stylesheet serves every level.
      if (NESTING_AT_RULES.test(prelude) && !printOnly)
        walkStyleRules(css, open + 1, bodyEnd, endOf, visit, unreadable);
      // @font-face, @keyframes, @import and the rest hide nothing.
    } else if (prelude) {
      visit(prelude, css.slice(open + 1, bodyEnd));
    }
    index = cursor;
  }
}

function hiddenSelectorsFromStylesheets(root: AnyNode): StylesheetRules {
  const rules: StylesheetRules = { rules: [], unreadable: 0 };
  const visit = (node: AnyNode): void => {
    if (isTag(node) && node.name === 'style') {
      const css = node.children
        .filter(isText)
        .map((t) => t.data)
        .join('')
        .replace(/\/\*[\s\S]*?\*\//g, '');
      const counter = { count: 0 };
      eachStyleRule(
        css,
        (selectors, declarations) => {
          const parsed = parseStyle(declarations);
          if (!hidesContent(parsed)) {
            if (usesUnresolvedVariable(parsed)) rules.unreadable += 1;
            return;
          }
          for (const raw of selectors.split(',')) {
            if (!raw.trim()) continue;
            const rule = parseHidingSelector(raw);
            if (rule) rules.rules.push(rule);
            // A hiding rule we could not apply means text a client would hide is still in the output. Counted,
            // not guessed at: `unreadableHidingRules` is how the reader learns that.
            else if (!INTERACTION_PSEUDO.test(raw.toLowerCase())) rules.unreadable += 1;
          }
        },
        counter,
      );
      rules.unreadable += counter.count;
    }
    if ('children' in node) for (const child of (node as Element).children) visit(child);
  };
  visit(root);
  return rules;
}

function textLength(node: AnyNode): number {
  if (isText(node)) return node.data.replace(/\s+/g, ' ').trim().length;
  if ('children' in node) return (node as Element).children.reduce((sum, child) => sum + textLength(child), 0);
  return 0;
}

/** CSS attribute comparison, so `div[data-x]` hides the divs carrying it rather than every div. */
function attributeMatches(actual: string | undefined, attribute: { operator: string; value: string }): boolean {
  if (actual === undefined) return false;
  const value = attribute.value.toLowerCase();
  const found = actual.toLowerCase();
  switch (attribute.operator) {
    case '':
      return true;
    case '=':
      return found === value;
    case '~=':
      return found.split(/\s+/).includes(value);
    case '|=':
      return found === value || found.startsWith(`${value}-`);
    case '^=':
      return found.startsWith(value);
    case '$=':
      return found.endsWith(value);
    case '*=':
      return found.includes(value);
    default:
      return false;
  }
}

function isHiddenElement(element: Element, rules: StylesheetRules): boolean {
  const attribs = element.attribs;
  if ('hidden' in attribs) return true;
  if ((attribs['aria-hidden'] ?? '').toLowerCase() === 'true') return true;
  const id = (attribs.id ?? '').toLowerCase();
  const classes = new Set((attribs.class ?? '').toLowerCase().split(/\s+/).filter(Boolean));
  for (const rule of rules.rules) {
    if (rule.tag && rule.tag !== element.name) continue;
    if (rule.id && rule.id !== id) continue;
    if (rule.classes.some((name) => !classes.has(name))) continue;
    if (rule.attributes.some((attribute) => !attributeMatches(attribs[attribute.name], attribute))) continue;
    return true;
  }
  const style = parseStyle(attribs.style);
  if (hidesContent(style)) return true;
  // A custom property in a hiding-relevant place cannot be read without the cascade. The element is kept — removing
  // it on a guess would eat text a reader can see — and counted, so the reader is told the sanitiser was unsure.
  if (usesUnresolvedVariable(style)) rules.unreadable += 1;
  // <font size="1"> and smaller is still readable; only an explicit zero is hidden.
  if (element.name === 'font' && attribs.size !== undefined && Number(attribs.size) <= 0) return true;
  return false;
}

/** Removes hidden nodes in place and counts them. */
function prune(nodes: ChildNode[], rules: StylesheetRules, report: SanitizeReport): ChildNode[] {
  const kept: ChildNode[] = [];
  for (const node of nodes) {
    if (isComment(node)) {
      // A comment is content a reader never sees, and an injection hidden in one used to leave no trace at all:
      // removed before the counting branch, so `hiddenElements` stayed at zero and the reader was told nothing.
      if (node.data.trim()) {
        report.hiddenElements += 1;
        report.hiddenChars += node.data.trim().length;
      }
      continue;
    }
    if (isText(node)) {
      // Strip before conversion: the converter treats a zero-width space as a word break.
      const stripped = stripInvisible(node.data);
      report.invisibleCharsRemoved += stripped.removed;
      node.data = stripped.text;
    }
    if (isTag(node)) {
      // `<template>`, `<noscript>`, `<title>` and the rest are never shown, and counted for the same reason a
      // comment is. A `<style>` block is the exception: its text is a stylesheet, not something anybody was meant
      // to read, and counting every message's CSS as "hidden content" would make the number meaningless.
      if (DROP_TAGS.has(node.name)) {
        const length = node.name === 'style' ? 0 : textLength(node);
        if (length > 0) {
          report.hiddenElements += 1;
          report.hiddenChars += length;
        }
        continue;
      }
      if (isHiddenElement(node, rules)) {
        report.hiddenElements += 1;
        report.hiddenChars += textLength(node);
        continue;
      }
      const style = parseStyle(node.attribs.style);
      const color = normaliseColor(style.get('color'));
      const background = normaliseColor(style.get('background-color') ?? style.get('background'));
      if (color && background && color === background) report.sameColorElements += 1;
      node.children = prune(node.children, rules, report);
      for (const child of node.children) child.parent = node;
    }
    kept.push(node);
  }
  return kept;
}

function hostOf(href: string): { host: string | null; protocol: string | null } {
  try {
    const url = new URL(href);
    return { host: url.hostname.toLowerCase() || null, protocol: url.protocol };
  } catch {
    return { host: null, protocol: null };
  }
}

/**
 * Suffixes under which anyone can register, so the last two labels are not the owner. Not the full public suffix
 * list — that is a downloaded, versioned dataset — but enough that `attacker.co.uk` and `victim.co.uk` are not
 * treated as the same organisation, which silently suppressed the mismatch flag.
 */
const MULTI_LABEL_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'me.uk',
  'ltd.uk',
  'plc.uk',
  'net.uk',
  'sch.uk',
  'ac.uk',
  'gov.uk',
  'com.au',
  'net.au',
  'org.au',
  'edu.au',
  'gov.au',
  'id.au',
  'co.nz',
  'net.nz',
  'org.nz',
  'govt.nz',
  'co.jp',
  'or.jp',
  'ne.jp',
  'ac.jp',
  'go.jp',
  'com.br',
  'com.cn',
  'com.hk',
  'com.sg',
  'com.tr',
  'com.mx',
  'com.ar',
  'com.tw',
  'co.za',
  'co.in',
  'co.kr',
  'co.il',
  'com.pl',
  'com.ua',
  'com.ph',
  'com.my',
  'com.vn',
  'com.eg',
  'com.sa',
  'github.io',
  'gitlab.io',
  'pages.dev',
  'workers.dev',
  'vercel.app',
  'netlify.app',
  'herokuapp.com',
  'blogspot.com',
  'wordpress.com',
  'notion.site',
  'r2.dev',
  's3.amazonaws.com',
]);

function registrable(host: string): string {
  const parts = host.split('.');
  if (parts.length <= 2) return host;
  const lastTwo = parts.slice(-2).join('.');
  return MULTI_LABEL_SUFFIXES.has(lastTwo) ? parts.slice(-3).join('.') : lastTwo;
}

/** An ASCII letter, digit or `-`: what a host's label is made of, as a link's text is read for one. */
function isLabelCode(code: number): boolean {
  return isLetterCode(code) || (code >= 0x30 && code <= 0x39) || code === 0x2d;
}

function isLetterCode(code: number): boolean {
  return (code >= 0x61 && code <= 0x7a) || (code >= 0x41 && code <= 0x5a);
}

/**
 * The first thing in a link's text that reads as a host — labels each ending in a dot, then two letters or more — or
 * null: what `/([a-z0-9-]+\.)+[a-z]{2,}/i` finds, read in one pass.
 *
 * That pattern started again at every character of a run of labels that held no host, and read the run to its end
 * each time: a link's text of 40,000 hyphens took seconds, and doubling it quadrupled the time (code scanning,
 * js/polynomial-redos). A run of labels joined by dots holds a host or does not wherever in its first label the
 * reading starts, and a label later in the run sees only what the first does, so each run is read once and stepped
 * past whole when it holds none. Within a run, the most labels are tried first and then one fewer each time, as the
 * pattern's repetition gives them back.
 */
export function hostShownIn(text: string): string | null {
  const length = text.length;
  let index = 0;
  while (index < length) {
    if (!isLabelCode(text.charCodeAt(index))) {
      index++;
      continue;
    }
    const start = index;
    // Where each label after a dot starts, and so where the last two letters or more may start.
    const afterDots: number[] = [];
    let cursor = index;
    for (;;) {
      let end = cursor;
      while (end < length && isLabelCode(text.charCodeAt(end))) end++;
      if (end === cursor || text.charCodeAt(end) !== 0x2e) {
        cursor = end;
        break;
      }
      afterDots.push(end + 1);
      cursor = end + 1;
    }
    for (let candidate = afterDots.length - 1; candidate >= 0; candidate--) {
      const from = afterDots[candidate] ?? length;
      let end = from;
      while (end < length && isLetterCode(text.charCodeAt(end))) end++;
      if (end - from >= 2) return text.slice(start, end);
    }
    index = cursor;
  }
  return null;
}

/** Analyses one link as a human would see it: its visible text versus where it really goes. */
export function analyseLink(text: string, href: string): SanitizedLink {
  const flags: LinkFlag[] = [];
  const { host, protocol } = hostOf(href);
  if (!host) {
    if (protocol === 'mailto:') return { text, domain: href.slice(7).split('@')[1]?.split('?')[0] ?? null, flags };
    flags.push(protocol ? 'non-http' : 'unparseable');
    return { text, domain: null, flags };
  }
  if (protocol !== 'http:' && protocol !== 'https:') flags.push('non-http');
  if (host.split('.').some((label) => label.startsWith('xn--'))) flags.push('punycode');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) flags.push('ip-literal');
  if (URL_SHORTENERS.has(host)) flags.push('shortener');
  const shown = hostShownIn(text.replace(/^https?:\/\//i, ''));
  if (shown) {
    const shownHost = shown.toLowerCase();
    if (registrable(shownHost) !== registrable(host)) flags.push('text-domain-mismatch');
  }
  return { text, domain: host, flags };
}

// Moved to ./chars.ts, beside the character table, because `neutralise` needs it too. Re-exported here so the
// sanitiser's own callers and tests keep their import path.
export { stripInvisible } from './chars.ts';

/**
 * Converts email HTML to plain text for a model to read: hidden content removed, links rendered as
 * `text [domain]`, images never loaded, invisible characters stripped — with a report of everything removed.
 */
export function sanitizeHtmlToText(
  html: string,
  options: {
    wordwrap?: number | false;
    /**
     * Leave out the `[domain]` after a link and the `[image not loaded]` placeholder.
     *
     * Those annotations exist for a reader: they say where a link really goes. They are wrong when the output is
     * being *compared* with the plain-text twin of the same message, because the plain part has no such
     * annotations — and comparing the two then reports a mismatch on every message containing a link, which is
     * how a check meant to catch a mismatched message ends up refusing ordinary ones.
     */
    plain?: boolean;
  } = {},
): SanitizedText {
  const report = emptyReport();
  const document = parseDocument(html, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
  const rules = hiddenSelectorsFromStylesheets(document);
  document.children = prune(document.children, rules, report);
  // Counted after pruning, because the element walk adds to it too: anything hidden through a custom property this
  // cannot resolve is kept in the output and reported here rather than passed off as visible.
  report.unreadableHidingRules = rules.unreadable;
  // Re-escaped on the way out. The document was parsed with its entities decoded, so a text that read `&lt;!-- x --&gt;`
  // now holds `<!-- x -->`; written back unescaped, the converter below parsed it again as a comment — or `&lt;x&gt;`
  // as a tag — and the text a mail client shows literally vanished. For a reader that dropped what the sender wrote;
  // for the outbound check it meant the recipient could see text the comparison never read. `utf8` escapes only
  // `& < >` and no-break spaces, so nothing else about the text changes.
  const cleanedHtml = render(document, { encodeEntities: 'utf8' });

  const text = convert(cleanedHtml, {
    wordwrap: options.wordwrap ?? false,
    selectors: [
      {
        selector: 'a',
        format: 'agentLink',
      },
      { selector: 'img', format: 'agentImage' },
    ],
    formatters: {
      agentLink: (elem, walk, builder) => {
        const href = (elem.attribs?.href ?? '').trim();
        walk(elem.children, builder);
        if (href) {
          const link = analyseLink(textOf(elem), href);
          report.links.push(link);
          if (options.plain) return;
          const flagText = link.flags.length ? ` ${link.flags.join(' ')}` : '';
          builder.addInline(` [${link.domain ?? 'link'}${flagText}]`, { noWordTransform: true });
        }
      },
      agentImage: (elem, _walk, builder) => {
        report.imagesNotLoaded += 1;
        if (options.plain) return;
        const alt = (elem.attribs?.alt ?? '').trim();
        builder.addInline(alt ? `[image: ${alt}, not loaded]` : '[image not loaded]', { noWordTransform: true });
      },
    },
  });
  // Entities decoded by the converter (e.g. &#8203;) can still produce invisible characters.
  const stripped = stripInvisible(text);
  report.invisibleCharsRemoved += stripped.removed;
  return { text: stripped.text.trim(), report };
}

interface TextNodeLike {
  children?: unknown[] | undefined;
  type?: string | undefined;
  data?: string | undefined;
}

function textOf(node: TextNodeLike): string {
  if (node.type === 'text') return node.data ?? '';
  const children = (node.children ?? []) as TextNodeLike[];
  return children.map(textOf).join('').replace(/\s+/g, ' ').trim();
}

/** Plain-text bodies get the same invisible-character treatment as HTML ones. */
export function sanitizePlainText(text: string): SanitizedText {
  const report = emptyReport();
  const stripped = stripInvisible(text);
  report.invisibleCharsRemoved = stripped.removed;
  return { text: stripped.text, report };
}

export interface OutboundHtmlReport {
  /** What a recipient sees, as text (hidden content removed) — compared with the draft's text part. */
  visibleText: string;
  /** The same text with link and image annotations left out, for comparing against a plain-text part. */
  comparableText: string;
  /** Content a recipient would not see, with why; shown to the approver, never silently dropped. */
  hidden: { reason: string; text: string }[];
  /** Every URL in the HTML with its full query string, and where it appears. */
  urls: { where: string; url: string }[];
  /** URLs a mail client fetches on open — each one a potential beacon carrying data out. */
  remoteResources: string[];
  /** `<form>` elements. Mail clients do not submit them, but their presence says the message is trying. */
  forms: number;
  /** Interactive fields — input, button, select, textarea — whether or not they sit inside a form. */
  formFields: number;
  scripts: number;
  /**
   * Every picture or piece of media a mail client would draw, whatever its source: `data:`, `cid:` and relative as
   * well as remote, and an `<img>` with no source at all, whose alt text a client shows in its place.
   *
   * None of them is in the text a preview shows. Remote ones are in `remoteResources` as well: that list is about
   * what is fetched, this one about what is drawn, and a `data:` image is drawn without being fetched.
   */
  images: { where: string; url: string }[];
  /**
   * Markup that makes a mail client show text other than `comparableText`, or the same text in another order.
   *
   * `comparableText` is the HTML's text in source order, and a sender compares it with the text part. Each entry is a
   * way for the two to agree while the recipient reads something else: a stylesheet that adds or moves text, inline
   * CSS that does the same, bidi markup and characters that reorder it, drawings and embedded documents with text of
   * their own, elements that show their markup as text, and table and list markup a client draws out of source order.
   * `reason` is a phrase a refusal can quote as it is.
   */
  alterations: { where: string; reason: string }[];
}

const URL_ATTRIBUTES = [
  'href',
  'xlink:href',
  'src',
  'action',
  'background',
  'poster',
  'data',
  'formaction',
  'cite',
  'longdesc',
];
const AUTO_LOADING = new Set([
  'img',
  'image',
  'iframe',
  'frame',
  'object',
  'embed',
  'video',
  'audio',
  'source',
  'track',
  'input',
]);
/** SVG elements that fetch what their `href` or `xlink:href` points at, where an HTML element's `href` is a link. */
const SVG_LOADING = new Set(['image', 'feimage', 'use']);
/** Elements that draw a picture or play media. Every source they have is an image, whatever its scheme. */
const MEDIA_TAGS = new Set(['img', 'image', 'feimage', 'video', 'audio', 'source']);
/** The attributes that give those elements something to draw. */
const MEDIA_SOURCES = ['src', 'srcset', 'href', 'xlink:href', 'poster', 'lowsrc', 'dynsrc'];
/** Media that shows something even with no source: an image's alt text, a player's frame. */
const DRAWN_WITHOUT_SOURCE = new Set(['img', 'video', 'audio']);
const FORM_FIELD_TAGS = new Set(['input', 'button', 'select', 'textarea']);
const CSS_URL = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
/** The CSS image functions that take their source as a plain string rather than inside url(). */
const CSS_IMAGE_FUNCTION = /(?:image-set|image|cross-fade|element)\s*\(([^)]*)\)/gi;
const CSS_IMPORT = /@import\s+(['"])(.*?)\1/gi;

/**
 * Elements whose presence alone means the recipient may read something other than the text compared.
 *
 * None of them has a place in a message an agent writes, and each has been, or is, a way past the text comparison:
 * a stylesheet can add text with `::before` or fetch another with `@import`; a drawing or a formula lays out text and
 * images of its own; an embedded document shows another page inside the message; an `<xmp>` shows its markup as text;
 * a `<base>` sends every relative link and image somewhere the preview never named.
 */
const ELEMENT_ALTERATIONS: Readonly<Record<string, string>> = {
  style: 'a <style> block, which can add, hide, move or restyle any text',
  link: 'a <link>, which can load a stylesheet',
  base: 'a <base>, which changes where every relative link and image points',
  bdo: 'a <bdo>, which forces the order its text is shown in',
  svg: 'an <svg> drawing, which places text and images of its own',
  math: 'a <math> formula, which lays out text in an order of its own',
  iframe: 'an <iframe>, which shows another document inside the message',
  frame: 'a <frame>, which shows another document inside the message',
  frameset: 'a <frameset>, which shows other documents inside the message',
  object: 'an <object>, which shows another document inside the message',
  embed: 'an <embed>, which shows another document inside the message',
  applet: 'an <applet>, which shows another document inside the message',
  portal: 'a <portal>, which shows another document inside the message',
  fencedframe: 'a <fencedframe>, which shows another document inside the message',
  xmp: 'an <xmp>, which shows markup as text',
  plaintext: 'a <plaintext>, which shows markup as text',
  listing: 'a <listing>, which shows markup as text',
};

/** What a client keeps where it is written inside each part of a table. Anything else it moves out, above the table. */
const TABLE_CONTENT: Readonly<Record<string, ReadonlySet<string>>> = {
  table: new Set(['caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'script', 'template', 'style']),
  thead: new Set(['tr', 'script', 'template', 'style']),
  tbody: new Set(['tr', 'script', 'template', 'style']),
  tfoot: new Set(['tr', 'script', 'template', 'style']),
  tr: new Set(['td', 'th', 'script', 'template', 'style']),
};

/**
 * Right-to-left letters: the Hebrew, Arabic, Syriac, Thaana, N'Ko and later blocks, their presentation forms, the
 * supplementary ranges Unicode gives a right-to-left default, and the right-to-left mark.
 */
const RIGHT_TO_LEFT = /[\u0590-\u08FF\u200F\uFB1D-\uFDFF\uFE70-\uFEFE]|[\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
/** The bidi formatting characters: marks, embeddings, overrides and isolates. */
const BIDI_CONTROL = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

/** Schemes a mail client resolves without the network: inline data, a part of the same message, or nothing at all. */
const LOCAL_SCHEMES = new Set(['data', 'cid', 'mid', 'about', 'blob', 'javascript']);

/**
 * Whether a client reaches out over the network to load this.
 *
 * Not only http(s): `file://host/share` and `\\host\share` are opened over SMB by Outlook on Windows, which hands the
 * reader's credentials to the host, and anything else with a scheme is something some client may try. What stays
 * local is data carried in the message itself — `data:`, `cid:` — and a relative URL with nothing to resolve against.
 */
function isRemote(url: string): boolean {
  // Browsers drop tabs and newlines from a URL before reading it, so `ht&#9;tp://` is http.
  const compact = url.trim().replace(/[\t\n\r]/g, '');
  if (/^[\\/]{2}/.test(compact)) return true;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(compact)?.[1]?.toLowerCase();
  return scheme !== undefined && !LOCAL_SCHEMES.has(scheme);
}

/** The URLs of a `srcset`, where a `data:` URL may itself hold a comma: a URL runs to whitespace, not to a comma. */
function srcsetUrls(value: string): string[] {
  const urls: string[] = [];
  let rest = value;
  for (;;) {
    rest = rest.replace(/^[\s,]+/, '');
    if (!rest) return urls;
    const url = /^\S+/.exec(rest)?.[0] ?? '';
    rest = rest.slice(url.length);
    if (url.endsWith(',')) {
      urls.push(url.replace(/,+$/, ''));
      continue;
    }
    urls.push(url);
    const next = rest.indexOf(',');
    rest = next < 0 ? '' : rest.slice(next + 1);
  }
}

/**
 * Whether text holds anything a client lays out right to left. A bidi control character is not looked for here: it is
 * reported wherever it appears, as the text is visited.
 */
function readsRightToLeft(text: string): boolean {
  return RIGHT_TO_LEFT.test(text);
}

/** Properties that only add text when their value is a string or a function such as `symbols()`. */
const STRING_DRAWING_PROPERTIES = new Set([
  'list-style',
  'list-style-type',
  'quotes',
  'text-overflow',
  'text-emphasis',
  'text-emphasis-style',
  'hyphenate-character',
]);

/** What one declaration of a style attribute does to the text shown, or null when it leaves the text as written. */
function declarationEffect(property: string, value: string): string | null {
  switch (property) {
    case 'content':
      return 'adds text';
    case 'direction':
      return value === 'ltr' ? null : 'reorders text';
    case 'unicode-bidi':
      return value === 'normal' ? null : 'reorders text';
    case 'writing-mode':
      return value === 'horizontal-tb' ? null : 'turns the direction text runs in';
    case 'text-orientation':
      return value === 'mixed' ? null : 'turns the direction text runs in';
    case 'transform':
    case 'rotate':
    case 'scale':
    case 'translate':
    case 'box-reflect':
      return value === 'none' ? null : 'moves, turns or mirrors text';
    case 'float':
      return value === 'none' ? null : 'moves text out of its place';
    case 'position':
      return value === 'static' ? null : 'moves text out of its place';
    case 'order':
    case 'flex-order':
    case 'box-ordinal-group':
      return 'reorders text';
    case 'flex-direction':
    case 'flex-flow':
    case 'flex-wrap':
    case 'box-direction':
      return /reverse/.test(value) ? 'reorders text' : null;
    case 'display':
      return /table-(?:header-group|footer-group|caption)/.test(value) ? 'moves text out of order' : null;
    case 'caption-side':
      return 'moves text out of order';
    case 'text-security':
      return 'draws shapes in place of text';
  }
  if (property.startsWith('offset')) return value === 'none' ? null : 'moves text out of its place';
  if (property.startsWith('grid')) return 'places text out of order';
  if (property.startsWith('counter-')) return 'changes the numbers a list shows';
  if (STRING_DRAWING_PROPERTIES.has(property) && /["'(]/.test(value)) return 'adds text';
  return null;
}

/**
 * What a `style` attribute does to the text a recipient sees: each declaration that adds text, reorders it, moves it,
 * or draws something in its place, as a phrase for a refusal.
 *
 * A style that cannot be read with confidence is reported as such. CSS escapes and comments are both read by a
 * browser — `con\74ent` is `content`, `u\72l(` is `url(`, and a comment may sit between a property and its colon —
 * and a string-level reading misses all of them. A message an agent writes has no use for either.
 */
function styleAlterations(style: string): string[] {
  const found: string[] = [];
  if (/\\|\/\*/.test(style)) found.push('a style attribute with CSS escapes or comments, which this check cannot read');
  for (const [written, value] of parseStyle(style)) {
    const effect = declarationEffect(written.replace(/^-(?:webkit|moz|ms|o)-/, ''), value);
    if (effect) found.push(`\`${written}\` in a style attribute, which ${effect}`);
  }
  return found;
}

/**
 * Analyses HTML an agent is about to send. The opposite of the inbound sanitiser: it shows hidden content instead of
 * dropping it, and lists every URL and every resource a mail client would load on open, every image it would draw,
 * and everything that would make it show text other than the text compared — so a preview cannot look clean while
 * the HTML carries a beacon, a picture, hidden text or rearranged text to the recipient.
 */
export function analyseOutboundHtml(html: string): OutboundHtmlReport {
  const document = parseDocument(html, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
  const rules = hiddenSelectorsFromStylesheets(document);
  const report: OutboundHtmlReport = {
    visibleText: '',
    comparableText: '',
    hidden: [],
    urls: [],
    remoteResources: [],
    forms: 0,
    formFields: 0,
    scripts: 0,
    images: [],
    alterations: [],
  };
  const addUrl = (where: string, url: string, autoLoads: boolean): void => {
    const trimmed = url.trim();
    if (!trimmed) return;
    report.urls.push({ where, url: trimmed });
    if (autoLoads && isRemote(trimmed)) report.remoteResources.push(trimmed);
    if (/^\s*javascript:/i.test(trimmed)) report.scripts += 1;
  };
  const addImage = (where: string, url: string): void => {
    report.images.push({ where, url: url.trim() });
  };
  const alter = (where: string, reason: string): void => {
    report.alterations.push({ where, reason });
  };
  const visitImages = (node: Element, tag: string): void => {
    const isImageInput = tag === 'input' && (node.attribs.type ?? '').trim().toLowerCase() === 'image';
    if (MEDIA_TAGS.has(tag) || isImageInput) {
      let sources = 0;
      for (const name of MEDIA_SOURCES) {
        const value = node.attribs[name];
        if (value === undefined) continue;
        sources += 1;
        if (name === 'srcset') for (const url of srcsetUrls(value)) addImage(`${tag}[srcset]`, url);
        else addImage(`${tag}[${name}]`, value);
      }
      if (sources === 0 && DRAWN_WITHOUT_SOURCE.has(tag)) addImage(tag, '');
    }
    if (node.attribs.background !== undefined) addImage(`${tag}[background]`, node.attribs.background);
    const style = node.attribs.style;
    if (style !== undefined) {
      for (const match of style.matchAll(CSS_URL)) addImage(`${tag}[style]`, match[2] ?? '');
      for (const match of style.matchAll(CSS_IMAGE_FUNCTION)) {
        const strings = [...(match[1] ?? '').matchAll(/(['"])(.*?)\1/g)].map((string) => string[2] ?? '');
        for (const url of strings.length > 0 ? strings : [match[0]]) {
          addImage(`${tag}[style]`, url);
          if (strings.length > 0) addUrl(`${tag}[style]`, url, true);
        }
      }
    }
  };
  const visitTable = (node: Element, tag: string): void => {
    const kept = TABLE_CONTENT[tag];
    if (!kept) return;
    const strays = node.children.some((child) =>
      isText(child) ? child.data.trim() !== '' : isTag(child) && !kept.has(child.name.toLowerCase()),
    );
    if (strays) alter(tag, `content directly inside a <${tag}>, which a client moves above the table`);
    if (tag !== 'table') return;
    const parts = node.children.filter(isTag).map((child) => child.name.toLowerCase());
    const rows = (name: string) => name === 'tbody' || name === 'tr';
    const footer = parts.indexOf('tfoot');
    if (footer >= 0 && parts.slice(footer + 1).some(rows)) {
      alter('tfoot', 'a <tfoot> written before other rows, which a client shows last');
    }
    const header = parts.indexOf('thead');
    if (header >= 0 && parts.slice(0, header).some((name) => rows(name) || name === 'tfoot')) {
      alter('thead', 'a <thead> written after other rows, which a client shows first');
    }
    const caption = parts.indexOf('caption');
    if (caption >= 0 && parts.slice(0, caption).some((name) => rows(name) || name === 'thead' || name === 'tfoot')) {
      alter('caption', 'a <caption> written after rows, which a client shows first');
    }
  };
  const visit = (nodes: ChildNode[], hiddenAncestor: boolean): void => {
    for (const node of nodes) {
      if (isComment(node)) {
        if (node.data.trim()) report.hidden.push({ reason: 'comment', text: node.data.trim().slice(0, 500) });
        continue;
      }
      if (isText(node)) {
        // Stripped from both sides of the comparison as an invisible character, so the text part could read 12345678
        // while the HTML carried an override that shows it reversed.
        const control = BIDI_CONTROL.exec(node.data)?.[0];
        if (control !== undefined) {
          const code = (control.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0');
          alter('text', `a bidi control character (U+${code}), which reorders text`);
        }
        continue;
      }
      if (!isTag(node)) continue;
      // Lower-cased here although the parser is asked to: inside an <svg> it keeps the case written, `feImage`.
      const tag = node.name.toLowerCase();
      if (tag === 'script') report.scripts += 1;
      if (tag === 'form') report.forms += 1;
      else if (FORM_FIELD_TAGS.has(tag)) report.formFields += 1;
      const element = ELEMENT_ALTERATIONS[tag];
      if (element !== undefined) alter(tag, element);
      if (tag === 'style') {
        const css = node.children
          .filter(isText)
          .map((t) => t.data)
          .join('');
        for (const match of css.matchAll(CSS_URL)) addUrl('style block', match[2] ?? '', true);
        for (const match of css.matchAll(CSS_IMPORT)) addUrl('style block', match[2] ?? '', true);
        continue;
      }
      for (const [name, value] of Object.entries(node.attribs)) {
        if (name.startsWith('on')) report.scripts += 1;
        if (URL_ATTRIBUTES.includes(name)) {
          const autoLoads =
            name === 'background' ||
            (name === 'src' && AUTO_LOADING.has(tag)) ||
            (name === 'data' && tag === 'object') ||
            name === 'poster' ||
            ((name === 'href' || name === 'xlink:href') && SVG_LOADING.has(tag));
          addUrl(`${tag}[${name}]`, value, autoLoads || (tag === 'link' && name === 'href'));
        }
        if (name === 'srcset') {
          for (const url of srcsetUrls(value)) addUrl(`${tag}[srcset]`, url, true);
        }
        if (name === 'style') {
          for (const match of value.matchAll(CSS_URL)) addUrl(`${tag}[style]`, match[2] ?? '', true);
          for (const reason of styleAlterations(value)) alter(`${tag}[style]`, reason);
        }
      }
      visitImages(node, tag);
      visitTable(node, tag);
      // Bidi. `dir="ltr"` is the direction every message already has, and `auto` or `<bdi>` settle on it when their
      // text holds nothing right-to-left; anything else can show the text in an order the preview does not.
      const dir = node.attribs.dir?.trim().toLowerCase();
      if (dir === 'rtl') alter(`${tag}[dir]`, 'dir="rtl", which reorders text');
      else if (dir !== undefined && dir !== 'ltr' && readsRightToLeft(textOfNode(node))) {
        alter(`${tag}[dir]`, 'a dir attribute around right-to-left text, which can reorder it');
      }
      if (tag === 'bdi' && readsRightToLeft(textOfNode(node))) {
        alter('bdi', 'a <bdi> around right-to-left text, which can reorder it');
      }
      // Lists. The text conversion numbers from `start` in the list's own `type`, as a client does; these three it
      // does not follow, so the text part would show different numbers from the ones the recipient reads.
      if (tag === 'ol' && 'reversed' in node.attribs) {
        alter('ol[reversed]', 'a reversed list, which a client numbers the other way round');
      }
      if (tag === 'li' && 'value' in node.attribs) {
        alter('li[value]', 'a list item with a number of its own, which the text does not show');
      }
      if (tag === 'li' && 'type' in node.attribs) {
        alter('li[type]', 'a list item with a numbering of its own, which the text does not show');
      }
      let hidden = hiddenAncestor;
      if (!hiddenAncestor && (isHiddenElement(node, rules) || DROP_TAGS.has(tag))) {
        hidden = true;
        const text = textLength(node) > 0 ? textOfNode(node) : '';
        if (text || !DROP_TAGS.has(tag)) report.hidden.push({ reason: hiddenReason(node), text: text.slice(0, 500) });
      }
      visit(node.children, hidden);
    }
  };
  visit(document.children, false);
  report.visibleText = sanitizeHtmlToText(html).text;
  report.comparableText = sanitizeHtmlToText(html, { plain: true }).text;
  return report;
}

function textOfNode(node: AnyNode): string {
  if (isText(node)) return node.data;
  if ('children' in node) return (node as Element).children.map(textOfNode).join(' ').replace(/\s+/g, ' ').trim();
  return '';
}

function hiddenReason(element: Element): string {
  if (DROP_TAGS.has(element.name)) return `<${element.name}> is never shown`;
  if ('hidden' in element.attribs) return 'hidden attribute';
  if ((element.attribs['aria-hidden'] ?? '').toLowerCase() === 'true') return 'aria-hidden';
  if (element.attribs.style && hidesContent(parseStyle(element.attribs.style)))
    return `inline style: ${element.attribs.style.slice(0, 120)}`;
  return 'hidden by a stylesheet rule';
}
