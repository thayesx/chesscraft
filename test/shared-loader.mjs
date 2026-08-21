/**
 * Test-only module resolver.
 *
 * The browser maps the bare `shared/` prefix via the import map in replay.html.
 * Node has no import maps, so this hook resolves the same prefix to the real
 * directory, letting the tests import the viewer exactly as the browser does
 * rather than forcing production code into a Node-shaped path.
 */
export function resolve(specifier, context, next) {
  if (specifier.startsWith('shared/')) {
    return next(new URL(`../${specifier}`, import.meta.url).href, context)
  }
  return next(specifier, context)
}
