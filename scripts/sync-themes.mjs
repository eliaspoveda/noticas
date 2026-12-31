#!/usr/bin/env node
// Keeps all 6 platform theme files in sync with packages/core/src/themes.json:
//   - packages/board/src/styles/tokens-themes.css (CSS palette rules + optional shape/surface overrides, and the Corners choices)
//   - packages/board/src/theme.js (light/dark ID lists, and which are Noticas's own)
//   - packages/board/src/text.js (display labels)
//   - apps/android/.../ThemePalette.java (Android palette table + optional surface style, and the Corners choices)
//   - apps/android/.../res/values/theme_accents.xml (Android native control accent overlays)
//   - apps/android/.../MainActivity.java (palette -> ThemeOverlay resource map)
//
// Usage:
//   node scripts/sync-themes.mjs --write   # regenerate all delimited sections
//   node scripts/sync-themes.mjs --check   # exit non-zero if any file is out of sync

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path => fileURLToPath(new URL(`../${path}`, import.meta.url));
const manifest = JSON.parse(readFileSync(root('packages/core/src/themes.json'), 'utf8'));
const { corners, themes } = manifest;

const styleName = id => id.split('-').map(part => part[0].toUpperCase() + part.slice(1)).join('');
const javaHex = hex => `0xFF${hex.slice(1).toLowerCase()}`;
const jsKey = id => (/^[a-z]+$/.test(id) ? id : `'${id}'`);
// The faint tint of a hovered, pressed or highlighted row, as a percentage of the text colour. The same percentage
// shows more in some themes than others, so most set their own; theme-contrast.test.mjs has the least that shows.
const highlightStrength = theme => theme.strengths?.highlight ?? (theme.mode === 'dark' ? 7 : 10);
// Sidebar fields omitted in themes.json inherit the theme's main colours, so tinted bars only declare what differs.
const resolveSidebar = theme => {
  const sb = theme.sidebar;
  if (!sb) return null;
  const c = theme.colors;
  const r = theme.readable ?? {};
  return {
    background: sb.background,
    foreground: sb.foreground ?? c.foreground,
    text: sb.text,
    selection: sb.selection,
    line: sb.line,
    accentText: sb.accentText ?? r.accentText ?? c.accent,
    red: sb.red ?? r.redText ?? c.red,
    highlight: sb.highlight ?? highlightStrength(theme),
  };
};
const px = n => (n === 0 ? '0px' : `${n}px`);
const brandRadius = control => (control <= 0 ? '0%' : control <= 6 ? '13.333%' : '21.667%');

const SURFACE_CSS_MAP = [
  ['radiusControl', '--theme-radius-control', px],
  ['radiusCard', '--theme-radius-card', px],
  ['radiusPanel', '--theme-radius-panel', px],
  ['radiusChip', '--theme-radius-chip', px],
  ['radiusCheck', '--theme-radius-check', px],
  ['paperGradientEnd', '--theme-paper-fill', end => `linear-gradient(180deg,var(--paper),${end})`],
  ['surfaceGradientEnd', '--theme-surface-fill', end => `linear-gradient(180deg,var(--surface),${end})`],
  ['panelFill', '--theme-panel-fill', v => v],
  ['chromeFill', '--theme-chrome-fill', v => v],
  ['primaryBg', '--theme-primary-bg', v => v],
  ['cardBorder', '--theme-card-border', v => v],
  ['cardShadow', '--theme-card-shadow', v => v],
  ['panelShadow', '--theme-panel-shadow', v => v],
  ['popoverShadow', '--theme-popover-shadow', v => v],
  ['panelBackdropFilter', '--theme-panel-backdrop-filter', v => v],
  ['chromeBackdropFilter', '--theme-chrome-backdrop-filter', v => v],
];

function renderCssThemes() {
  return themes.map(theme => {
    const c = theme.colors;
    const r = theme.readable ?? {};
    const s = theme.strengths ?? {};
    const sf = theme.surface ?? {};
    const pr = theme.primary;
    const sb = resolveSidebar(theme);
    const lines = [
      `[data-palette="${theme.id}"] {`,
      `  --theme-accent:${c.accent}; --theme-selection:${c.selection}; --theme-muted:${c.muted};`,
      `  --theme-background:${c.background}; --theme-dark-background:${c.darkBackground}; --theme-lighter-background:${c.lighterBackground};`,
      `  --theme-foreground:${c.foreground};`,
      `  --theme-red:${c.red}; --theme-yellow:${c.yellow}; --theme-green:${c.green};`,
    ];
    const extras = [];
    if (r.accentText) extras.push(`--theme-accent-text:${r.accentText}`);
    if (r.primaryInk) extras.push(`--theme-primary-ink:${r.primaryInk}`);
    if (r.redText) extras.push(`--theme-red-text:${r.redText}`);
    if (r.greenText) extras.push(`--theme-green-text:${r.greenText}`);
    if (r.yellowText) extras.push(`--theme-yellow-text:${r.yellowText}`);
    if (s.detail !== undefined) extras.push(`--theme-detail-strength:${s.detail}%`);
    if (s.muted !== undefined) extras.push(`--theme-muted-strength:${s.muted}%`);
    if (s.subtle !== undefined) extras.push(`--theme-subtle-strength:${s.subtle}%`);
    if (s.quiet !== undefined) extras.push(`--theme-quiet-strength:${s.quiet}%`);
    if (highlightStrength(theme) !== 10) extras.push(`--theme-highlight-strength:${highlightStrength(theme)}%`);
    if (s.openCategory !== undefined) extras.push(`--theme-open-category-strength:${s.openCategory}%`);
    if (extras.length) lines.push(`  ${extras.join('; ')};`);

    if (pr) {
      lines.push(`  --theme-primary-fill:${pr.fill}; --theme-primary-ink:${pr.ink}; --theme-primary-pressed:${pr.pressed};`);
      lines.push('  --theme-button-fill:var(--primary-fill); --theme-button-fill-hover:var(--primary-fill-pressed); --theme-button-line:transparent; --theme-button-ink:var(--primary-ink);');
    }
    if (sb) {
      lines.push(`  --theme-sidebar-background:${sb.background}; --theme-sidebar-foreground:${sb.foreground}; --theme-sidebar-text:${sb.text}; --theme-sidebar-selection:${sb.selection};`);
      lines.push(`  --theme-sidebar-line:${sb.line}; --theme-sidebar-accent-text:${sb.accentText}; --theme-sidebar-red:${sb.red}; --theme-sidebar-highlight:color-mix(in srgb,${sb.foreground} ${sb.highlight}%,transparent);`);
    }

    const surfaceExtras = [];
    for (const [key, cssVar, format] of SURFACE_CSS_MAP) {
      if (sf[key] !== undefined) surfaceExtras.push(`${cssVar}:${format(sf[key])}`);
    }
    if (sf.radiusControl) surfaceExtras.push(`--theme-radius-brand:${brandRadius(sf.radiusControl)}`);
    if (sf.chosenEdge === false) {
      surfaceExtras.push('--theme-chosen-line:transparent', '--theme-chosen-fill:color-mix(in srgb,var(--theme-accent) 22%,transparent)');
    }
    if (theme.noticas) {
      surfaceExtras.push(`--theme-scroll-shadow-color:${theme.mode === 'dark' ? 'rgb(0 0 0 / 25%)' : 'rgb(0 0 0 / 7%)'}`);
    }
    if (sf.font === 'sans') {
      surfaceExtras.push('--theme-font:var(--font-sans)', '--theme-font-scale:1px');
    } else if (sf.font === 'mono') {
      surfaceExtras.push('--theme-font:var(--font-mono)', '--theme-font-scale:0px');
    }
    if (surfaceExtras.length) lines.push(`  ${surfaceExtras.join('; ')};`);

    // Drop trailing semicolon on last declaration line for clean formatting.
    lines[lines.length - 1] = lines[lines.length - 1].replace(/;$/, '');
    lines.push('}');
    return lines.join('\n');
  }).join('\n');
}

// The Corners setting's choices, which override the theme's own radii.
function renderCssCorners() {
  return Object.entries(corners).map(([name, r]) => [
    `:root[data-corners="${name}"],:root[data-corners="${name}"] [data-palette] {`,
    `  --radius-control:${px(r.radiusControl)}; --radius-card:${px(r.radiusCard)}; --radius-panel:${px(r.radiusPanel)}; --radius-chip:${px(r.radiusChip)}; --radius-check:${px(r.radiusCheck)}; --radius-brand:${brandRadius(r.radiusControl)}`,
    '}',
  ].join('\n')).join('\n');
}

function renderThemeJsIds() {
  const light = themes.filter(t => t.mode === 'light').map(t => `'${t.id}'`);
  const dark = themes.filter(t => t.mode === 'dark').map(t => `'${t.id}'`);
  return [
    'export const colorThemes = {',
    `  light: [${light.join(', ')}],`,
    '  dark: [',
    `    ${dark.join(', ')},`,
    '  ],',
    '};',
    `const noticasThemes = [${themes.filter(t => t.noticas).map(t => `'${t.id}'`).join(', ')}];`,
  ].join('\n');
}

function renderTextJsLabels() {
  const entries = themes.map(t => `${jsKey(t.id)}: '${t.label}'`);
  const lines = ['  colorThemes: {'];
  for (let i = 0; i < entries.length; i += 4) {
    lines.push(`    ${entries.slice(i, i + 4).join(', ')},`);
  }
  lines.push('  },');
  return lines.join('\n');
}

function renderJavaThemes() {
  const light = themes.filter(t => t.mode === 'light');
  const dark = themes.filter(t => t.mode === 'dark');
  const formatIds = (name, list) => [
    `    public static final String[] ${name} = {`,
    `            ${list.map(t => `"${t.id}"`).join(', ')}`,
    '    };',
  ].join('\n');

  const formatPut = theme => {
    const c = theme.colors;
    const r = theme.readable ?? {};
    const s = theme.strengths ?? {};
    const sf = theme.surface;
    const accentText = r.accentText ?? c.accent;
    const primaryInk = r.primaryInk ?? c.background;
    const danger = r.redText ?? c.red;
    const success = r.greenText ?? c.green;
    const yellowInk = r.yellowText ?? '#211600';
    const detail = s.detail ?? 70;
    const muted = s.muted ?? 90;
    const subtle = s.subtle ?? 85;
    const quiet = s.quiet ?? 52;
    const pr = theme.primary;
    const sb = resolveSidebar(theme);
    const primaryArg = pr ? `,\n                new Primary(${javaHex(pr.fill)}, ${javaHex(pr.ink)}, ${javaHex(pr.pressed)})` : sb ? ', null' : '';
    const sidebarArg = sb ? `,\n                new Sidebar(${[sb.background, sb.foreground, sb.text, sb.selection, sb.accentText, sb.red].map(javaHex).join(', ')}, ${sb.highlight})` : '';
    const surfaceArg = sf
      ? `,\n                new Surface(${sf.radiusControl ?? 0}f, ${sf.radiusCard ?? 0}f, ${sf.radiusPanel ?? 0}f, ${sf.radiusChip ?? 0}f, ${sf.radiusCheck ?? 0}f, ${sf.panelBorderDp ?? 2}f, ${sf.cardElevationDp ?? 0}f, ${sf.panelElevationDp ?? 0}f, ${sf.paperGradientEnd ? javaHex(sf.paperGradientEnd) : '0'}, ${sf.surfaceGradientEnd ? javaHex(sf.surfaceGradientEnd) : '0'}, ${sf.blurRadiusDp ?? 0}f, "${sf.font ?? 'mono'}", ${sf.panelBorder ? javaHex(sf.panelBorder) : '0'}, ${sf.chosenEdge !== false})`
      : pr || sb ? ', Surface.OMARCHY' : '';
    return [
      `        put(m, "${theme.id}", "${theme.label}", ${theme.mode === 'dark'},`,
      `                ${javaHex(c.background)}, ${javaHex(c.darkBackground)}, ${javaHex(c.lighterBackground)}, ${javaHex(c.selection)}, ${javaHex(c.muted)}, ${javaHex(c.foreground)},`,
      `                ${javaHex(c.accent)}, ${javaHex(accentText)}, ${javaHex(primaryInk)}, ${javaHex(danger)}, ${javaHex(c.green)}, ${javaHex(success)},`,
      `                ${javaHex(c.yellow)}, ${javaHex(yellowInk)},`,
      `                ${detail}, ${muted}, ${subtle}, ${quiet}, ${highlightStrength(theme)}, ${s.openCategory ?? 0}${surfaceArg}${primaryArg}${sidebarArg});`,
    ].join('\n');
  };

  return [
    formatIds('LIGHT_IDS', light),
    '',
    formatIds('DARK_IDS', dark),
    '',
    `    private static final Set<String> NOTICAS_IDS = Set.of(${themes.filter(t => t.noticas).map(t => `"${t.id}"`).join(', ')});`,
    '',
    '    /** The Corners setting\'s choices: control, card, panel, chip and check radii. */',
    '    private static final Map<String, float[]> CORNERS = Map.of(',
    Object.entries(corners).map(([name, r]) => `            "${name}", new float[]{${r.radiusControl}f, ${r.radiusCard}f, ${r.radiusPanel}f, ${r.radiusChip}f, ${r.radiusCheck}f}`).join(',\n') + ');',
    '',
    '    private static final Map<String, ThemePalette> ALL;',
    '',
    '    static {',
    '        Map<String, ThemePalette> m = new LinkedHashMap<>();',
    `        // ${light.length} Light palettes`,
    ...light.map(formatPut),
    '',
    `        // ${dark.length} Dark palettes`,
    ...dark.map(formatPut),
    '        ALL = Collections.unmodifiableMap(m);',
    '    }',
  ].join('\n');
}

function renderAndroidAccentsXml() {
  return themes.map(theme => {
    const parent = theme.mode === 'dark' ? 'Dark' : 'Light';
    const highlight = (theme.readable?.accentText ?? theme.colors.accent).toUpperCase();
    return [
      `    <style name="ThemeOverlay.Noticas.${styleName(theme.id)}" parent="android:ThemeOverlay.Material.${parent}">`,
      `        <item name="android:colorAccent">${highlight}</item>`,
      '    </style>',
    ].join('\n');
  }).join('\n');
}

function renderMainActivityOverlays() {
  const entries = themes.map((theme, index) => {
    const comma = index < themes.length - 1 ? ',' : ');';
    return `            Map.entry("${theme.id}", R.style.ThemeOverlay_Noticas_${styleName(theme.id)})${comma}`;
  });
  return [
    '    private static final Map<String, Integer> THEME_OVERLAYS = Map.ofEntries(',
    ...entries,
  ].join('\n');
}

const TARGETS = [
  {
    file: 'packages/board/src/styles/tokens-themes.css',
    start: '/* @generated:themes:start */',
    end: '/* @generated:themes:end */',
    render: renderCssThemes,
  },
  {
    file: 'packages/board/src/styles/tokens-themes.css',
    start: '/* @generated:corners:start */',
    end: '/* @generated:corners:end */',
    render: renderCssCorners,
  },
  {
    file: 'packages/board/src/theme.js',
    start: '// @generated:theme-ids:start',
    end: '// @generated:theme-ids:end',
    render: renderThemeJsIds,
  },
  {
    file: 'packages/board/src/text.js',
    start: '  // @generated:theme-labels:start',
    end: '  // @generated:theme-labels:end',
    render: renderTextJsLabels,
  },
  {
    file: 'apps/android/app/src/main/java/com/grupico/noticas/ThemePalette.java',
    start: '    // @generated:themes:start',
    end: '    // @generated:themes:end',
    render: renderJavaThemes,
  },
  {
    file: 'apps/android/app/src/main/res/values/theme_accents.xml',
    start: '    <!-- @generated:theme-accents:start -->',
    end: '    <!-- @generated:theme-accents:end -->',
    render: renderAndroidAccentsXml,
  },
  {
    file: 'apps/android/app/src/main/java/com/grupico/noticas/MainActivity.java',
    start: '    // @generated:theme-overlays:start',
    end: '    // @generated:theme-overlays:end',
    render: renderMainActivityOverlays,
  },
];

export function syncThemes({ write = false } = {}) {
  const stale = [];
  for (const target of TARGETS) {
    const fullPath = root(target.file);
    const current = readFileSync(fullPath, 'utf8');
    const startIdx = current.indexOf(target.start);
    const endIdx = current.indexOf(target.end);
    if (startIdx < 0 || endIdx < 0 || endIdx < startIdx) {
      throw new Error(`Missing generator markers (${target.start} .. ${target.end}) in ${target.file}`);
    }
    const next = `${current.slice(0, startIdx + target.start.length)}\n${target.render()}\n${current.slice(endIdx)}`;
    if (next !== current) {
      stale.push(target.file);
      if (write) writeFileSync(fullPath, next);
    }
  }
  return stale;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const write = process.argv.includes('--write');
  const check = process.argv.includes('--check');
  if (!write && !check) {
    console.error('Usage: node scripts/sync-themes.mjs [--write | --check]');
    process.exit(2);
  }
  const stale = syncThemes({ write });
  if (check && stale.length) {
    console.error('Theme files out of sync with packages/core/src/themes.json:\n  ' + stale.join('\n  '));
    console.error('Run `node scripts/sync-themes.mjs --write` to update them.');
    process.exit(1);
  }
  if (write) {
    console.log(stale.length ? `Updated:\n  ${stale.join('\n  ')}` : 'All theme files already up to date.');
  }
}
