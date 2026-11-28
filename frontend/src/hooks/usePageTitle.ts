import { useEffect } from 'react'

const APP_NAME = 'EVE CapNav'

/** Browser tab reads "Page · EVE CapNav". */
export function usePageTitle(title: string | undefined, context: string = APP_NAME) {
  useEffect(() => {
    document.title = title ? `${title} · ${context}` : context
    return () => {
      document.title = APP_NAME
    }
  }, [title, context])
}
