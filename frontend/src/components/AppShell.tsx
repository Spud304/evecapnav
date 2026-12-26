import { useState, type ReactNode } from 'react'
import { applyTheme, readTheme, type Theme } from '../lib/theme'

export function AppShell({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(readTheme)
  const toggleTheme = () => {
    const next: Theme = theme === 'light' ? 'dark' : 'light'
    applyTheme(next)
    setTheme(next)
  }
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-10 items-center gap-3 border-b border-line bg-panel px-3">
        <h1 className="flex items-center gap-2 text-title font-semibold tracking-tight">
          <img src={`/favicon-${theme}.svg`} alt="" className="h-5 w-5" />
          EVE CapNav
        </h1>
        <div className="ml-auto flex items-center gap-3 text-muted">
          <button
            type="button"
            onClick={toggleTheme}
            className="text-ui hover:text-fg"
            data-testid="shell.theme"
            title="switch between light and dark"
          >
            {theme === 'light' ? 'Dark' : 'Light'}
          </button>
        </div>
      </header>
      <main className="min-h-0 flex-1 overflow-auto p-4">{children}</main>
      <footer className="flex h-6 items-center justify-between border-t border-line px-3 text-label text-muted">
        <span>evecapnav</span>
        <span>data: EVE SDE · ESI · zKillboard</span>
      </footer>
    </div>
  )
}
