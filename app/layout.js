import './globals.css'
import { LanguageProvider } from '@/contexts/LanguageContext'

export const metadata = {
  title: 'Shroudly - Unseen. Unstoppable.',
  description: 'Advanced DPI Bypass Technology by Codeshare Technology Ltd',
}

/* Everything this window needs is already inside it: the interface talks to the
 * app over the preload bridge, never over the network. Saying so explicitly
 * means that even if something were injected into the page, it would have
 * nowhere to send what it found — and the log it could read contains the sites
 * the user visited. Styles and the hydration script are inline by the
 * framework's design, so those stay permitted. The Tauri build's bridge to the
 * window shell is a request to the shell itself (ipc: on macOS and Linux,
 * ipc.localhost on Windows), never leaving the computer; without it Tauri
 * falls back to a slower path after a refused first try. */
const CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self' ipc: http://ipc.localhost",
  "form-action 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
].join('; ');

/* Light or dark before the first paint (Appearance.js decides it again once
 * the app runs): the window never shows the other look for a frame. */
const THEME_FIRST = "try{var t=localStorage.getItem('shroudly_theme')||'system',d=t==='dark';"
  + "if(t!=='dark'&&t!=='light'){var v=null;try{v=window.electron&&window.electron.systemDark&&window.electron.systemDark()}catch(e){}"
  + "d=typeof v==='boolean'?v:!(window.matchMedia&&matchMedia('(prefers-color-scheme: light)').matches)}"
  + "if(!d)document.documentElement.setAttribute('data-theme','light')}catch(e){}";

export default function RootLayout({ children }) {
  return (
    <html lang="en" dir="ltr" suppressHydrationWarning>
      <head>
        <meta httpEquiv="Content-Security-Policy" content={CSP} />
        <script dangerouslySetInnerHTML={{ __html: THEME_FIRST }} />
      </head>
      <body>
        <LanguageProvider>
          {children}
        </LanguageProvider>
      </body>
    </html>
  )
}
