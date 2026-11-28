import { resolveActiveBranch, setActiveBranch } from '@rms/ui-kit';
import { createContext, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { AdminSession } from './auth.js';
import { clearAdmin, switchBranch } from './auth.js';

interface AdminState {
  session: AdminSession;
  branchId: string;
  branches: string[];
  switchTo: (branchId: string) => Promise<void>;
  logout: () => void;
}

const AdminContext = createContext<AdminState | null>(null);

export function AdminProvider({
  session,
  onSession,
  onLogout,
  children,
}: {
  session: AdminSession;
  onSession: (session: AdminSession) => void;
  onLogout: () => void;
  children: ReactNode;
}): JSX.Element {
  const [branchId, setBranchId] = useState(() => resolveActiveBranch(session.staff.branch_ids));

  const value = useMemo<AdminState>(
    () => ({
      session,
      branchId,
      branches: session.staff.branch_ids,
      switchTo: async (next: string) => {
        const switched = await switchBranch(next);
        if (switched) {
          onSession(switched);
          setBranchId(next);
          setActiveBranch(next);
        }
      },
      logout: () => {
        clearAdmin();
        onLogout();
      },
    }),
    [branchId, onLogout, onSession, session],
  );

  return <AdminContext.Provider value={value}>{children}</AdminContext.Provider>;
}

export function useAdmin(): AdminState {
  const value = useContext(AdminContext);
  if (!value) throw new Error('useAdmin outside provider');
  return value;
}
