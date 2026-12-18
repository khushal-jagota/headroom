// This page belongs to the native shell, outside the failed screen copy.
const workspace = location.search === '?workspace';
document.querySelector('h1').textContent = workspace
  ? 'Panels could not reopen your workspace'
  : 'Panels could not open the update';
document.getElementById('message').textContent = workspace
  ? 'Try again to return to your last screen.'
  : 'Your work stays here. Try the updated screens again.';
const retry = document.getElementById('retry');
const result = document.getElementById('result');
retry.addEventListener('click', async () => {
  retry.disabled = true;
  result.textContent = workspace ? 'Reopening your workspace…' : 'Opening the updated Panels…';
  try {
    if (await window.panels.retryScreens()) return;
    result.textContent = workspace ? 'Your workspace is not ready. Try again.' : 'The updated screens are not ready. Try again.';
  } catch {
    result.textContent = workspace ? 'Panels could not reopen your workspace. Try again.' : 'Panels could not check the updated screens. Try again.';
  }
  retry.disabled = false;
});
