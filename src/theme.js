// Works out readable colours for the section bar from the two colours chosen in Settings.
const hex = (v, d) => /^#[0-9a-f]{6}$/i.test(String(v || '').trim()) ? String(v).trim().toLowerCase() : d;
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const lum = h => { const [r, g, b] = rgb(h).map(c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const mix = (a, b, t) => '#' + rgb(a).map((c, i) => Math.round(c * t + rgb(b)[i] * (1 - t)).toString(16).padStart(2, '0')).join('');

function navTheme(site) {
  const bg = hex(site.nav_bg, '#ffffff'), accent = hex(site.nav_accent, '#d7193a');
  const dark = lum(bg) < 0.35;
  const onAccent = contrast(accent, '#ffffff') >= contrast(accent, '#141821') ? '#ffffff' : '#141821';
  if (!dark) {
    const activeFg = contrast(accent, bg) >= 3 ? accent : '#141821';
    return { bg, accent, dark, fg: mix('#5d6474', bg, 0.9), hover: mix('#141821', bg, 0.06), hoverFg: '#141821', activeBg: mix(accent, bg, 0.12), activeFg, border: mix('#141821', bg, 0.1) };
  }
  const same = contrast(accent, bg) < 1.6;
  return { bg, accent, dark, fg: 'rgba(255,255,255,.82)', hover: 'rgba(255,255,255,.12)', hoverFg: '#ffffff', activeBg: same ? 'rgba(255,255,255,.2)' : accent, activeFg: same ? '#ffffff' : onAccent, border: 'rgba(0,0,0,.15)' };
}

module.exports = { navTheme, hex };
