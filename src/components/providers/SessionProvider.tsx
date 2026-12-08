"use client"

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import type { Session } from "@supabase/supabase-js"
import { getSupabaseBrowserClient, isSupabaseConfigured } from "@/lib/supabase/client"
import {
  checkIsAdmin,
  claimFirstAdmin,
  ensureUserProfile,
  signInWithGoogle as signInWithGoogleRepo,
  signOutUser as signOutUserRepo,
  type AppUser,
  type UserPrivateProfile,
  type UserPublicProfile,
} from "@/lib/data/repository"

type SessionContextValue = {
  user: AppUser | null
  session: Session | null
  authReady: boolean
  isAdmin: boolean
  dbConnected: boolean
  publicProfile: UserPublicProfile | null
  privateProfile: UserPrivateProfile | null
  configError: string
  signInWithGoogle: () => Promise<AppUser | null>
  signOutUser: () => Promise<void>
  refreshProfile: () => Promise<void>
  claimAdmin: () => Promise<boolean>
}

const SessionContext = createContext<SessionContextValue | null>(null)

function toAppUser(session: Session | null): AppUser | null {
  if (!session?.user) return null
  const meta = session.user.user_metadata ?? {}
  return {
    id: session.user.id,
    uid: session.user.id,
    email: session.user.email ?? null,
    displayName: (meta.full_name as string | undefined) || (meta.name as string | undefined) || null,
    emailVerified: Boolean(session.user.email_confirmed_at || session.user.confirmed_at),
  }
}

export default function SessionProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const [user, setUser] = useState<AppUser | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [authReady, setAuthReady] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [dbConnected, setDbConnected] = useState(true)
  const [configError, setConfigError] = useState("")
  const [publicProfile, setPublicProfile] = useState<UserPublicProfile | null>(null)
  const [privateProfile, setPrivateProfile] = useState<UserPrivateProfile | null>(null)
  const syncTasksRef = useRef<Map<string, Promise<void>>>(new Map())

  const syncUser = useCallback(async (nextSession: Session | null) => {
    const nextUser = toAppUser(nextSession)
    setSession(nextSession)
    setUser(nextUser)

    if (!nextUser) {
      setIsAdmin(false)
      setPublicProfile(null)
      setPrivateProfile(null)
      return
    }

    const activeTask = syncTasksRef.current.get(nextUser.id)
    if (activeTask) {
      await activeTask
      return
    }

    const task = (async () => {
      try {
        const [adminFlag, profile] = await Promise.all([
          checkIsAdmin(nextUser),
          ensureUserProfile(nextUser),
        ])
        setIsAdmin(adminFlag)
        setPublicProfile(profile.publicProfile)
        setPrivateProfile(profile.privateProfile)
        setDbConnected(true)
      } catch (error) {
        console.error("Failed to sync Supabase profile:", error)
        setDbConnected(false)
      } finally {
        syncTasksRef.current.delete(nextUser.id)
      }
    })()

    syncTasksRef.current.set(nextUser.id, task)
    await task
  }, [])

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setConfigError(
        "اتصال دیتابیس پیکربندی نشده است: NEXT_PUBLIC_SUPABASE_URL و NEXT_PUBLIC_SUPABASE_ANON_KEY را در تنظیمات محیطی تنظیم کنید.",
      )
      setDbConnected(false)
      setAuthReady(true)
      return
    }

    const client = getSupabaseBrowserClient()
    let active = true

    void client.auth.getSession().then(({ data }) => {
      if (!active) return
      void syncUser(data.session)
      setAuthReady(true)
    })

    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((event, nextSession) => {
      if (!active) return
      if (event === "SIGNED_OUT") {
        void syncUser(null)
        return
      }
      void syncUser(nextSession)
    })

    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [syncUser])

  const signInWithGoogle = useCallback(async () => {
    // Google OAuth hands control to Supabase and then redirects back to the app;
    // there is no session to return synchronously.
    await signInWithGoogleRepo()
    return null
  }, [])

  const signOutUser = useCallback(async () => {
    await signOutUserRepo()
    setUser(null)
    setSession(null)
    setIsAdmin(false)
    setPublicProfile(null)
    setPrivateProfile(null)
    router.push("/")
  }, [router])

  const refreshProfile = useCallback(async () => {
    if (!user) return
    const profile = await ensureUserProfile(user)
    setPublicProfile(profile.publicProfile)
    setPrivateProfile(profile.privateProfile)
  }, [user])

  const claimAdmin = useCallback(async () => {
    const ok = await claimFirstAdmin()
    if (ok) setIsAdmin(true)
    return ok
  }, [])

  return (
    <SessionContext.Provider
      value={{
        user,
        session,
        authReady,
        isAdmin,
        dbConnected,
        publicProfile,
        privateProfile,
        configError,
        signInWithGoogle,
        signOutUser,
        refreshProfile,
        claimAdmin,
      }}
    >
      {children}
    </SessionContext.Provider>
  )
}

export function useSession() {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error("useSession must be used inside SessionProvider")
  return ctx
}

/** Backwards-compatible alias for the previous provider hook name. */
export const useFirebase = useSession
