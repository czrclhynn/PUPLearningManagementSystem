import { useState, type FormEvent } from "react";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { Logo } from "../../components/ui/Logo";
import { api, errorMessage } from "../../app/api";

export function ResetPassword({ token, onDone }: { token: string; onDone: () => void }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    if (password !== form.get("confirm")) {
      setError("The two passwords do not match.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      await api("/auth/password-reset/confirm", {
        method: "POST",
        body: { token, new_password: password },
      });
      setDone(true);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <section className="login-brand">
        <Logo />
        <div className="brand-message">
          <span className="eyebrow light">ACCOUNT SECURITY</span>
          <h1>Choose a new password.</h1>
        </div>
        <span className="brand-footer">Polytechnic University learning environment</span>
      </section>
      <section className="login-form-side">
        <div className="mobile-logo">
          <Logo />
        </div>
        {done ? (
          <div className="login-form">
            <span className="eyebrow">PASSWORD RESET</span>
            <h2>Password updated</h2>
            <p role="status">Your password has been changed. You can now sign in.</p>
            <button className="btn primary login-btn" onClick={onDone}>
              Back to sign in <ArrowRight size={18} />
            </button>
          </div>
        ) : (
          <form className="login-form" onSubmit={submit}>
            <span className="eyebrow">PASSWORD RESET</span>
            <h2>Reset your password</h2>
            <p className="subtitle">Use 12 to 128 characters.</p>
            {!token && (
              <p role="alert">This reset link is missing its token. Request a new link.</p>
            )}
            <label>
              New password
              <div className="input-wrap">
                <ShieldCheck size={18} />
                <input
                  required
                  name="password"
                  type="password"
                  aria-label="New password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                />
              </div>
            </label>
            <label>
              Confirm new password
              <div className="input-wrap">
                <ShieldCheck size={18} />
                <input
                  required
                  name="confirm"
                  type="password"
                  aria-label="Confirm new password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                />
              </div>
            </label>
            {error && <p role="alert">{error}</p>}
            <button className="btn primary login-btn" disabled={loading || !token}>
              {loading ? (
                <>
                  <span className="spinner" /> Resetting…
                </>
              ) : (
                <>
                  Reset password <ArrowRight size={18} />
                </>
              )}
            </button>
            <p className="support-copy">
              <button type="button" className="text-btn" onClick={onDone}>
                Back to sign in
              </button>
            </p>
          </form>
        )}
      </section>
    </div>
  );
}
