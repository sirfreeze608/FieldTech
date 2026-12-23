import React, { useEffect, useState } from 'react';
import { auth, signIn, db, getDoc, doc, setDoc } from '../lib/firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { useStore } from '../store/useStore';
import { LogIn, Loader2, AlertCircle } from 'lucide-react';
import { handleFirestoreError, OperationType } from '../lib/error-handler';
import { BrandLogo } from './BrandLogo';

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const { user, setUser, isAuthReady, setAuthReady } = useStore();
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      try {
        setAuthError(null);
        if (firebaseUser) {
          const userDoc = await getDoc(doc(db, 'users', firebaseUser.uid));
          if (userDoc.exists()) {
            const data = userDoc.data();
            setUser({
              uid: firebaseUser.uid,
              displayName: data.displayName || firebaseUser.displayName || 'Technician',
              email: data.email || firebaseUser.email || '',
              orgCode: data.orgCode || 'DEFAULT',
              role: data.role || 'technician',
              trade: data.trade || 'general',
              skills: data.skills || [],
              ...data,
            } as any);
          } else {
            const newUser = {
              uid: firebaseUser.uid,
              displayName: firebaseUser.displayName || 'Technician',
              email: firebaseUser.email || '',
              orgCode: 'DEFAULT',
              role: 'technician',
              trade: 'general',
              skills: [],
              lastActive: new Date().toISOString(),
            };
            await setDoc(doc(db, 'users', firebaseUser.uid), newUser);
            setUser(newUser as any);
          }
        } else {
          setUser(null);
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, firebaseUser ? `users/${firebaseUser.uid}` : 'users');
        setAuthError('Unable to load your profile right now. Please try signing in again.');
        setUser(null);
      } finally {
        setAuthReady(true);
      }
    });

    return () => unsubscribe();
  }, [setUser, setAuthReady]);

  const handleSignIn = async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      await signIn();
    } catch (error: any) {
      if (error?.code === 'auth/popup-closed-by-user') {
        setAuthError('Sign-in was canceled before finishing.');
      } else if (error?.code === 'auth/popup-blocked') {
        setAuthError('Your browser blocked the sign-in window. Please allow pop-ups and try again.');
      } else {
        setAuthError('Sign-in failed. Please try again.');
      }
    } finally {
      setSigningIn(false);
    }
  };

  if (!isAuthReady) {
    return (
      <div className="flex h-screen items-center justify-center bg-neutral-50 dark:bg-neutral-950">
        <Loader2 className="h-8 w-8 animate-spin text-neutral-400" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex h-screen flex-col items-center justify-center p-6 bg-neutral-50 dark:bg-neutral-950 text-center">
        <div className="mb-8 rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-100 dark:border-neutral-800 px-8 py-7 shadow-xl shadow-neutral-200/50 dark:shadow-none flex flex-col items-center">
          <BrandLogo size="lg" variant="mark" className="mb-4" />
          <h1 className="mb-1.5 text-3xl font-bold tracking-tight text-neutral-900 dark:text-neutral-100">Field Tech</h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400">Multi-Trade Field Operations &amp; Collaboration</p>
        </div>
        {authError && (
          <div className="mb-4 flex w-full max-w-xs items-start gap-2 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-left text-xs font-medium text-red-700 dark:text-red-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{authError}</span>
          </div>
        )}
        <button
          onClick={handleSignIn}
          disabled={signingIn}
          className="flex w-full max-w-xs items-center justify-center gap-3 rounded-xl bg-neutral-900 dark:bg-neutral-100 px-6 py-4 text-lg font-semibold text-white dark:text-neutral-900 transition-all hover:bg-neutral-800 dark:hover:bg-neutral-200 active:scale-[0.98] disabled:opacity-60"
        >
          {signingIn ? <Loader2 className="h-5 w-5 animate-spin" /> : <LogIn className="h-5 w-5" />}
          {signingIn ? 'Signing in...' : 'Sign in with Google'}
        </button>
      </div>
    );
  }

  return <>{children}</>;
}
