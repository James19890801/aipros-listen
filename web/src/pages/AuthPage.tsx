import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, type User } from "../lib/api";
import { Button, Card, Input } from "../components/ui";

export function AuthPage({ onAuthed }: { onAuthed: (user: User) => void }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const res = await api<{ user: User }>("/api/auth/local", {
        body: { name: name.trim(), phone: phone.trim() },
      });
      onAuthed(res.user);
      navigate("/", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "暂时进不去，请重试。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div lang="zh-CN" className="meeting-shell ears-shell flex min-h-screen items-center justify-center bg-ink p-6">
      <Card className="w-full max-w-md !rounded-2xl !border-0 !bg-panel !p-8 ring-1 ring-edge">
        <div className="mb-8">
          <p className="mb-3 text-sm font-semibold tracking-widest text-accent">AIPROS 聆听</p>
          <h1 className="text-3xl font-semibold tracking-tight text-gray-100">进入录音台</h1>
          <p className="mt-2 text-sm leading-6 text-gray-400">首次填写即可使用。下一次用同一个号码继续，不发短信。</p>
        </div>
        <form className="flex flex-col gap-5" onSubmit={submit} aria-busy={busy}>
          <label className="flex flex-col gap-2 text-sm font-medium text-gray-200" htmlFor="local-name">
            姓名
            <Input id="local-name" name="name" autoComplete="name" required maxLength={60}
              placeholder="请输入姓名" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="flex flex-col gap-2 text-sm font-medium text-gray-200" htmlFor="local-phone">
            电话
            <Input id="local-phone" name="tel" type="tel" inputMode="tel" autoComplete="tel" required maxLength={30}
              placeholder="请输入电话号码" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </label>
          {error && <p role="alert" className="text-sm text-rec">{error}</p>}
          <Button type="submit" className="mt-1 w-full" disabled={busy || !name.trim() || !phone.trim()}>
            {busy ? "正在进入…" : "进入录音台"}
          </Button>
        </form>
        <p className="mt-6 text-center text-xs text-gray-400">仅在这台电脑使用</p>
      </Card>
    </div>
  );
}
