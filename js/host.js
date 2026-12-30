/** The batch that this page is part of, when Batch shows the photo editor on top of itself (see editInPlace() in app.js); otherwise null. */
function find() {
  try {
    return (window.parent !== window && window.parent.__batchHost) || null;
  } catch {
    return null; // shown inside a page of another site
  }
}
export const host = find();
