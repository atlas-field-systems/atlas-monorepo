import { AuthenticationError, connect, login, resume, TransportError } from "@atlas-field-systems/client";
import { useRef, useState, type SubmitEvent } from "react";
import { createRoot } from "react-dom/client";

function SignIn({ interrupted, done }: { interrupted: boolean; done: (signedIn: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(interrupted ? "Sign-in interrupted. Try again." : "");
  const username = useRef<HTMLInputElement>(null), password = useRef<HTMLInputElement>(null);
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const secret = password.current!;
    setBusy(true);
    setError("");
    try {
      await login(location.origin, username.current!.value, secret.value);
      done(true);
    } catch (error) {
      if (error instanceof TransportError) return done(false);
      setError(error instanceof AuthenticationError ? "Wrong username or password." : (error instanceof Error ? error.message : String(error)));
      setBusy(false);
      secret.value = "";
      secret.focus();
    }
  }
  return (
    <form className="sign-in" onSubmit={submit}>
      <h1>Sign in to Atlas</h1>
      <label>Username<input ref={username} name="username" autoComplete="username" autoFocus required /></label>
      <label>Password<input ref={password} name="password" type="password" autoComplete="current-password" required /></label>
      {error && <p role="alert" data-tone="bad">{error}</p>}
      <button disabled={busy}>{busy ? "Signing in" : "Sign in"}</button>
    </form>
  );
}

function device() {
  const id = localStorage.getItem("atlas-device") ?? crypto.randomUUID();
  localStorage.setItem("atlas-device", id);
  const name = navigator.userAgent.includes("Mac") ? "Mac" : navigator.userAgent.includes("Windows") ? "Windows PC" : "Linux PC";
  return { kind: "interface" as const, name, deviceId: id };
}

/** Resume this tab's session. Without one, only an open Run accepts the device directly. */
async function connectDevice() {
  const identity = device();
  try {
    return await resume(location.origin, identity.name);
  } catch (error) {
    if (!(error instanceof AuthenticationError)) throw error;
    return connect(location.origin, identity);
  }
}

export async function join() {
  const boot = document.querySelector(".boot")!;
  let interrupted = false;
  for (;;) {
    try {
      return await connectDevice();
    } catch (error) {
      if (error instanceof AuthenticationError) {
        const root = createRoot(boot);
        const signedIn = await new Promise<boolean>(done => root.render(<SignIn interrupted={interrupted} done={done} />));
        interrupted = !signedIn;
        root.unmount();
        boot.textContent = "Connecting to Core";
      } else {
        boot.textContent = "Waiting for Core. " + (error instanceof Error ? error.message : String(error));
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
  }
}
