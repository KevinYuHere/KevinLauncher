try {
  const saved = localStorage.getItem('kl-web-theme')
  const theme = saved === 'blue' ? 'hacker' : saved
  if (['hacker', 'light'].includes(theme)) document.documentElement.dataset.theme = theme
} catch {
  /* Reading remains available when local storage is disabled. */
}
