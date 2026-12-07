/* Castcut docs: mark the home page so its wide layout can be styled. */
function markHome() {
  document.body.classList.toggle('cc-home', document.querySelector('.cc-hero') !== null);
}

// With navigation.instant, document$ fires on every page change; without it, once.
if (typeof document$ !== 'undefined') {
  document$.subscribe(markHome);
} else {
  document.addEventListener('DOMContentLoaded', markHome);
}
