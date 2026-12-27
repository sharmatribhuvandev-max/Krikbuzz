// Stylesheets are bundled by esbuild.
declare module '*.css';

/** Build id, injected by esbuild (shown in the footer, shared with the service worker). */
declare const __BUILD__: string;
