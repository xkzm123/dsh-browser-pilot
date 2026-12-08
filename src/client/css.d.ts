/**
 * The build imports stylesheets with `loader: { '.css': 'text' }`, so a CSS file
 * is a string at runtime. This declaration is what tells tsc so.
 */
declare module '*.css' {
  const content: string
  export default content
}
