import { createContext, useState, type ReactNode } from 'react'

export const ActivityAnnouncement = createContext<((text: string) => void) | undefined>(undefined)

/** A reload can replace a turn's markup without changing the activity VoiceOver just heard: it is said here, once. */
export function ActivityAnnouncements({ visible, children }: { visible: boolean; children: ReactNode }) {
  const [text, announce] = useState('')
  return (
    <ActivityAnnouncement.Provider value={announce}>
      {children}
      <span className="sr" role="status" aria-live={visible ? 'polite' : 'off'} data-chat-activity-announcement="">{text}</span>
    </ActivityAnnouncement.Provider>
  )
}
