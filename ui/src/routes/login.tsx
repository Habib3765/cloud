import { Button, Card, Description, Input, Label, Spinner, Tabs, TextField } from "@heroui/react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";
import PhoneIcon from "~icons/gravity-ui/person";
import QrIcon from "~icons/gravity-ui/qr-code";
import ShieldIcon from "~icons/gravity-ui/shield-check";
import FolderIcon from "~icons/gravity-ui/folder";
import PlayIcon from "~icons/gravity-ui/play";
import LinkIcon from "~icons/gravity-ui/link";
import { $api } from "@/api/client";
import { userMessage } from "@/api/errors";
import { newIdempotencyKey } from "@/features/shared/idempotency";
import { useAppLocale } from "@/lib/locale";
import { useTimeOnlyFormatter } from "@/lib/format";
import { getQueryClient } from "@/lib/queryClient";
import { currentUserQueryOptions } from "@/auth/queries";

type Step = "phone" | "code" | "password";
type Flow = {
  flowId: string;
  expiresAt: string;
  passwordRequired?: boolean;
  state?: string;
  qrUrl?: string;
  qrExpiresAt?: string;
};
type CookieSession = { authenticated: true; expiresAt: string };

export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>) => ({
    redirect:
      typeof search.redirect === "string" && search.redirect.startsWith("/")
        ? search.redirect
        : "/files",
  }),
  component: LoginPage,
});

function isSession(value: unknown): value is CookieSession {
  return Boolean(value && typeof value === "object" && "authenticated" in value);
}

const features = [
  { Icon: FolderIcon, title: "All your files", text: "Organised in folders, on any device" },
  { Icon: PlayIcon, title: "Instant preview", text: "Watch and view without downloading" },
  { Icon: LinkIcon, title: "Easy sharing", text: "Send a file with a simple link" },
];

const glow = (percent: number) => `color-mix(in srgb, var(--accent) ${percent}%, transparent)`;

function Brand() {
  return (
    <div className="flex items-center gap-3">
      <img
        src="/images/apple-touch-icon.png"
        alt=""
        className="size-12 rounded-xl"
        style={{ boxShadow: `0 8px 32px ${glow(30)}` }}
      />
      <div>
        <p className="text-xl font-semibold tracking-tight">Cloud</p>
        <p className="text-[10px] uppercase tracking-[0.24em] text-muted">Cloud Drive</p>
      </div>
    </div>
  );
}

function LoginPage() {
  const navigate = useNavigate();
  const { t } = useAppLocale();
  const formatTime = useTimeOnlyFormatter();
  const { redirect } = Route.useSearch();
  const [method, setMethod] = useState<"phone" | "qr">("phone");
  const [step, setStep] = useState<Step>("phone");
  const [flowId, setFlowId] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [qrUrl, setQrUrl] = useState("");
  const [qrExpiry, setQrExpiry] = useState("");

  const startPhone = $api.useMutation("post", "/v1/auth/telegram/start");
  const verifyCode = $api.useMutation("post", "/v1/auth/cookie/telegram/verify-code");
  const verifyPassword = $api.useMutation("post", "/v1/auth/cookie/telegram/verify-password");
  const startQr = $api.useMutation("post", "/v1/auth/telegram/qr/start");
  const pollQr = $api.useMutation("post", "/v1/auth/cookie/telegram/qr/poll");
  const pending = startPhone.isPending || verifyCode.isPending || verifyPassword.isPending;

  const finish = async () => {
    const query = currentUserQueryOptions();
    const qc = getQueryClient();
    await qc.invalidateQueries({ queryKey: query.queryKey });
    await qc.ensureQueryData(query);
    toast.success(t("login.signedIn"));
    await navigate({ to: redirect, replace: true });
  };

  const submitPhone = async () => {
    try {
      if (step === "phone") {
        const result = (await startPhone.mutateAsync({
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: { phoneNumber: phone.trim() },
        })) as Flow;
        setFlowId(result.flowId);
        setStep(result.passwordRequired ? "password" : "code");
        return;
      }
      if (step === "code") {
        const result = await verifyCode.mutateAsync({
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: { flowId, code: code.trim() },
        });
        if (isSession(result)) await finish();
        else setStep("password");
        return;
      }
      const result = await verifyPassword.mutateAsync({
        params: { header: { "Idempotency-Key": newIdempotencyKey() } },
        body: { flowId, password },
      });
      if (isSession(result)) await finish();
    } catch (error) {
      toast.error(t("login.signInFailed"), { description: userMessage(error) });
    }
  };

  useEffect(() => {
    if (method !== "qr") return;
    let active = true;
    let polling = false;
    let timer = 0;
    void startQr
      .mutateAsync({ params: { header: { "Idempotency-Key": newIdempotencyKey() } } })
      .then((result) => {
        if (!active) return;
        const flow = result as Flow;
        setFlowId(flow.flowId);
        setQrUrl(flow.qrUrl ?? "");
        setQrExpiry(flow.qrExpiresAt ?? flow.expiresAt);
        timer = window.setInterval(async () => {
          if (!active || polling) return;
          polling = true;
          try {
            const next = await pollQr.mutateAsync({
              params: { header: { "Idempotency-Key": newIdempotencyKey() } },
              body: { flowId: flow.flowId },
            });
            if (!active) return;
            if (isSession(next)) {
              active = false;
              window.clearInterval(timer);
              await finish();
              return;
            }
            const state = next as Flow;
            if (state.state === "password_required") {
              active = false;
              window.clearInterval(timer);
              setMethod("phone");
              setStep("password");
              return;
            }
            if (state.qrUrl) setQrUrl(state.qrUrl);
            if (state.qrExpiresAt) setQrExpiry(state.qrExpiresAt);
          } catch (error) {
            if (!active) return;
            active = false;
            window.clearInterval(timer);
            toast.error(t("login.qrStopped"), { description: userMessage(error) });
          } finally {
            polling = false;
          }
        }, 2500);
      })
      .catch((error) => {
        if (active) toast.error(t("login.qrFailed"), { description: userMessage(error) });
      });
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [method]);

  return (
    <main
      className="grid min-h-dvh bg-background text-foreground lg:grid-cols-[minmax(0,1.15fr)_minmax(26rem,0.85fr)]"
      style={{
        backgroundImage: `radial-gradient(60rem 40rem at 0% 0%, ${glow(14)}, transparent 70%), radial-gradient(45rem 35rem at 100% 100%, ${glow(10)}, transparent 70%)`,
      }}
    >
      <section className="hidden border-r border-border p-12 lg:flex lg:flex-col lg:justify-between xl:p-16">
        <Brand />
        <div className="my-auto max-w-xl py-10">
          <h1 className="text-5xl font-semibold leading-[1.1] tracking-tight xl:text-6xl">
            Your files.
            <br />
            <span className="text-accent">Always with you.</span>
          </h1>
          <p className="mt-5 max-w-md text-base leading-7 text-muted">
            Your personal cloud drive, powered by Telegram.
          </p>
          <ul className="mt-10 space-y-3">
            {features.map(({ Icon, title, text }) => (
              <li
                key={title}
                className="flex max-w-md items-center gap-4 rounded-2xl border border-border bg-surface/60 p-4 backdrop-blur"
              >
                <span
                  className="flex size-10 shrink-0 items-center justify-center rounded-xl text-accent"
                  style={{ background: glow(14) }}
                >
                  <Icon className="size-5" />
                </span>
                <span>
                  <span className="block text-sm font-medium">{title}</span>
                  <span className="block text-xs text-muted">{text}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <p className="text-xs text-muted">Private workspace</p>
      </section>
      <section className="flex flex-col items-center justify-center gap-8 px-4 py-10 sm:p-8 lg:p-12">
        <div className="lg:hidden">
          <Brand />
        </div>
        <Card
          className="w-full max-w-md rounded-3xl border border-border bg-surface/80 p-2 backdrop-blur-xl"
          style={{ boxShadow: `0 24px 80px ${glow(12)}` }}
        >
          <Card.Header className="block px-6 pt-6">
            <Card.Title className="text-2xl font-semibold tracking-tight">Welcome back</Card.Title>
            <Card.Description className="mt-1 text-sm">
              {t("login.cardTitle")}
            </Card.Description>
          </Card.Header>
          <Card.Content className="space-y-5 px-6 pb-6">
            <Tabs
              selectedKey={method}
              onSelectionChange={(key) => {
                setMethod(key as "phone" | "qr");
                setStep("phone");
              }}
            >
              <Tabs.ListContainer>
                <Tabs.List aria-label={t("login.methodLabel")}>
                  <Tabs.Tab id="phone">
                    <PhoneIcon className="size-4" /> {t("login.phoneTab")}
                  </Tabs.Tab>
                  <Tabs.Tab id="qr">
                    <QrIcon className="size-4" /> {t("login.qrTab")}
                  </Tabs.Tab>
                </Tabs.List>
              </Tabs.ListContainer>
              <Tabs.Panel id="phone" className="space-y-4 pt-4">
                {step === "phone" && (
                  <TextField className="grid gap-1">
                    <Label>{t("login.phoneLabel")}</Label>
                    <Input
                      autoFocus
                      className="h-12 text-base"
                      placeholder="+12025550123"
                      value={phone}
                      onChange={(event) => setPhone(event.target.value)}
                    />
                    <Description>{t("login.phoneHint")}</Description>
                  </TextField>
                )}
                {step === "code" && (
                  <TextField className="grid gap-1">
                    <Label>{t("login.codeLabel")}</Label>
                    <Input
                      autoFocus
                      className="h-12 text-base"
                      inputMode="numeric"
                      value={code}
                      onChange={(event) => setCode(event.target.value)}
                    />
                  </TextField>
                )}
                {step === "password" && (
                  <TextField className="grid gap-1">
                    <Label>{t("login.passwordLabel")}</Label>
                    <Input
                      autoFocus
                      className="h-12 text-base"
                      type="password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                    />
                  </TextField>
                )}
                <Button
                  className="h-12 w-full text-base font-semibold"
                  onPress={submitPhone}
                  isDisabled={
                    pending ||
                    (step === "phone" ? !phone.trim() : step === "code" ? !code.trim() : !password)
                  }
                >
                  {pending ? <Spinner size="sm" /> : <ShieldIcon className="size-4" />}
                  {step === "phone" ? t("login.sendCode") : t("login.verify")}
                </Button>
                {step !== "phone" && (
                  <Button
                    variant="ghost"
                    className="w-full"
                    onPress={() => {
                      setStep("phone");
                      setFlowId("");
                      setCode("");
                      setPassword("");
                    }}
                  >
                    {t("login.startAgain")}
                  </Button>
                )}
              </Tabs.Panel>
              <Tabs.Panel id="qr" className="space-y-4 pt-4">
                <div className="grid min-h-72 place-items-center rounded-xl border border-border bg-white p-5 text-black">
                  {qrUrl ? (
                    <QRCodeSVG value={qrUrl} size={220} aria-label={t("login.qrAria")} />
                  ) : (
                    <Spinner size="lg" />
                  )}
                </div>
                <div className="text-center">
                  <p className="font-medium">{t("login.scanTitle")}</p>
                  <p className="mt-1 text-xs text-muted">{t("login.scanHint")}</p>
                  <p className="mt-2 text-xs text-muted">
                    {t("login.expires")}{" "}
                    {qrExpiry ? formatTime.format(new Date(qrExpiry)) : t("login.qrSoon")}
                  </p>
                </div>
              </Tabs.Panel>
            </Tabs>
          </Card.Content>
        </Card>
        <p className="text-center text-xs text-muted lg:hidden">
          Your personal cloud drive, powered by Telegram.
        </p>
      </section>
    </main>
  );
}
