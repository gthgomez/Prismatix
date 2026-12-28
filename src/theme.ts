export type Theme = 'light' | 'dark';

export function readTheme(): Theme {
  try {
    return localStorage.getItem('prismatix-theme') === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  const switching = root.dataset.theme !== undefined && root.dataset.theme !== theme;
  if (switching) root.dataset.switchingTheme = '';
  root.dataset.theme = theme;
  if (switching) {
    // Commit text and surface colors in one paint. Inherited colors and
    // independently animated glass backgrounds can otherwise cross at 1:1.
    void root.offsetWidth;
    delete root.dataset.switchingTheme;
  }
  document.querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', theme === 'dark' ? '#03070b' : '#f7faff');
}
