import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { getCustomerSession, signInCustomer, signOutCustomer, type CustomerAccount } from "./api";

type State =
  | { status: "loading" | "error" | "guest" }
  | { status: "signed-in"; account: CustomerAccount };
type Session = State & { login: (email: string, password: string) => Promise<void>; logout: () => Promise<void> };
const SessionContext = createContext<Session | null>(null);

export function CustomerSessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ status: "loading" });
  useEffect(() => {
    let active = true;
    getCustomerSession().then(({ account }) => {
      if (active) setState(account ? { status: "signed-in", account } : { status: "guest" });
    }).catch(() => { if (active) setState({ status: "error" }); });
    return () => { active = false; };
  }, []);
  async function login(email: string, password: string) {
    const { account } = await signInCustomer(email, password);
    setState({ status: "signed-in", account });
  }
  async function logout() {
    await signOutCustomer();
    setState({ status: "guest" });
  }
  return <SessionContext.Provider value={{ ...state, login, logout }}>{children}</SessionContext.Provider>;
}

export function useCustomerSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error("Customer session provider is missing");
  return session;
}
