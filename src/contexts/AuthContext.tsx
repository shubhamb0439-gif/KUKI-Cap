import React, { createContext, useContext, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { AuthContextType, User } from '../types/auth';

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [minLoadingTime, setMinLoadingTime] = useState(true);
  const [isSigningOut, setIsSigningOut] = useState(false);

  useEffect(() => {
    const minLoadTimer = setTimeout(() => {
      setMinLoadingTime(false);
    }, 300);

    // Get initial session
    supabase.auth.getSession().then(async ({ data: { session }, error }) => {
      if (error) {
        console.error('Error getting session:', error);
        setLoading(false);
        setMinLoadingTime(false);
        return;
      }

      if (session?.user) {
        await fetchUserProfile(session.user.id);
      } else {
        setLoading(false);
      }
    }).catch((err) => {
      console.error('Failed to get session:', err);
      setLoading(false);
      setMinLoadingTime(false);
    });

    // Listen for auth changes
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      (async () => {
        if (session?.user && !isSigningOut) {
          setLoading(true);
          const isLogin = event === 'SIGNED_IN';
          await fetchUserProfile(session.user.id, isLogin);
        } else if (!session) {
          setUser(null);
          setLoading(false);
        }
      })();
    });

    return () => {
      clearTimeout(minLoadTimer);
      subscription.unsubscribe();
    };
  }, []);

  const fetchUserProfile = async (userId: string, isLoginAction = false) => {
    try {
      const { data: profileData, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .maybeSingle();

      if (error) {
        console.error('Error fetching user profile:', error);
        setUser(null);
        setLoading(false);
        setMinLoadingTime(false);
        return;
      }

      let data = profileData;

      if (!data) {
        console.log('Profile not found for authenticated user - retrying...');
        let retryData = null;

        for (let i = 0; i < 3; i++) {
          await new Promise(resolve => setTimeout(resolve, 500));

          const { data: attemptData } = await supabase
            .from('profiles')
            .select('*')
            .eq('id', userId)
            .maybeSingle();

          if (attemptData) {
            retryData = attemptData;
            console.log(`Profile found on retry attempt ${i + 1}`);
            break;
          }
        }

        if (!retryData) {
          console.log('Profile still not found after retries - signing out');
          await supabase.auth.signOut({ scope: 'local' });
          setUser(null);
          setLoading(false);
          setMinLoadingTime(false);
          return;
        }

        data = retryData;
      }

      // Check and expire trials on login
      if (isLoginAction) {
        try {
          await supabase.rpc('expire_subscription_trials');

          // Refetch profile to get updated data
          const { data: updatedData } = await supabase
            .from('profiles')
            .select('*')
            .eq('id', userId)
            .maybeSingle();

          if (updatedData) {
            // Use updated data instead
            data.subscription_plan = updatedData.subscription_plan;
            data.trial_ends_at = updatedData.trial_ends_at;
            data.ad_level = updatedData.ad_level;
            data.ads_enabled = updatedData.ads_enabled;
          }
        } catch (err) {
          console.error('Error checking trial expiration:', err);
        }
      }

      const userObject = {
        id: data.id,
        email: data.email,
        phone: data.phone,
        name: data.name,
        role: data.role,
        account_type: data.account_type,
        account_tier: data.account_tier,
        subscription_plan: data.subscription_plan,
        max_employees: data.max_employees,
        can_track_attendance: data.can_track_attendance,
        can_access_full_statements: data.can_access_full_statements,
        subscription_expires_at: data.subscription_expires_at,
        subscription_status: data.subscription_status,
        trial_ends_at: data.trial_ends_at,
        payment_method_added: data.payment_method_added,
        profile_photo: data.profile_photo,
        profession: data.profession,
        job_status: data.job_status,
        show_status_ring: data.show_status_ring,
        created_at: data.created_at,
      };

      console.log('User profile loaded:', {
        id: userObject.id,
        role: userObject.role,
        name: userObject.name
      });

      setUser(userObject);
      setLoading(false);

      if (isLoginAction) {
        await logLoginActivity(userId, data);
      }
    } catch (error: any) {
      console.error('Error fetching user profile:', error);
      // On abort or network error, just clear state
      setUser(null);
      setLoading(false);
      setMinLoadingTime(false);
    }
  };

  const logLoginActivity = async (userId: string, profileData: any) => {
    try {
      const userAgent = navigator.userAgent;
      const deviceType = /Mobile|Android|iPhone|iPad/.test(userAgent)
        ? 'mobile'
        : /Tablet/.test(userAgent)
        ? 'tablet'
        : 'desktop';

      await supabase.from('login_logs').insert({
        user_id: userId,
        email: profileData.email,
        phone: profileData.phone,
        name: profileData.name,
        account_type: profileData.account_type || profileData.role,
        login_time: new Date().toISOString(),
        user_agent: userAgent,
        device_type: deviceType,
        login_method: profileData.email?.includes('@') ? 'email' : 'phone'
      });
    } catch (error) {
      console.error('Error logging login activity:', error);
    }
  };

  const signIn = async (emailOrPhone: string, password: string) => {
    // Check if input is email or phone
    const isEmail = emailOrPhone.includes('@');

    let loginEmail = emailOrPhone;

    if (!isEmail) {
      // For phone login, convert to the email format we used during signup
      const phoneDigits = emailOrPhone.replace(/[^0-9]/g, '');

      if (!phoneDigits) {
        throw new Error('Please enter a valid phone number or email');
      }

      loginEmail = `user_${phoneDigits}@kuki.app`;
    }

    const { error } = await supabase.auth.signInWithPassword({
      email: loginEmail,
      password,
    });

    if (error) {
      if (error.message.includes('Invalid login credentials')) {
        throw new Error('Invalid credentials. Please check and try again.');
      }
      throw error;
    }
  };

  const signUp = async (email: string, password: string, name: string, role: 'employer' | 'employee') => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
    });

    if (error) throw error;

    if (data.user) {
      const { error: profileError } = await supabase
        .from('profiles')
        .insert({
          id: data.user.id,
          email,
          name,
          role,
        });

      if (profileError) throw profileError;
    }
  };

  const signOut = async () => {
    try {
      // Set signing out flag to prevent auth state change handlers
      setIsSigningOut(true);

      // Clear local state first
      setUser(null);

      // Sign out from Supabase
      await supabase.auth.signOut({ scope: 'local' });

      // Clear all local storage items related to Supabase
      const keys = Object.keys(localStorage);
      keys.forEach(key => {
        if (key.startsWith('sb-')) {
          localStorage.removeItem(key);
        }
      });

      // Clear hash and force reload to clear all state
      window.location.hash = '';
      setTimeout(() => {
        window.location.replace('/');
      }, 100);
    } catch (error) {
      console.error('Logout error:', error);
      // Force clear everything anyway
      setIsSigningOut(true);
      setUser(null);

      const keys = Object.keys(localStorage);
      keys.forEach(key => {
        if (key.startsWith('sb-')) {
          localStorage.removeItem(key);
        }
      });

      window.location.hash = '';
      setTimeout(() => {
        window.location.replace('/');
      }, 100);
    }
  };

  const refreshUser = async () => {
    if (user) {
      await fetchUserProfile(user.id);
    }
  };

  const isLoading = loading || minLoadingTime;

  return (
    <AuthContext.Provider value={{ user, profile: user, loading: isLoading, signIn, signUp, signOut, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}