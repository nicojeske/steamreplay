import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { commands } from "../../bindings";
import { unwrap } from "../../lib/ipc";
import { isConfigured, useFireshare } from "../../state/fireshare";
import { openLink } from "../../state/links";
import { toast } from "../../state/toasts";
import { CopyError } from "../CopyError";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { Modal } from "../ui/Modal";
import { Callout } from "../ui/misc";
import { YouAre } from "./YouAre";

/** The Fireshare server, connected through the browser (M12) or with a pasted API token. */
export function FireshareSection() {
  const config = useFireshare((s) => s.config);
  const setConfig = useFireshare((s) => s.setConfig);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [askDisconnect, setAskDisconnect] = useState(false);
  const check = useFireshare((s) => s.check);
  const connecting = useFireshare((s) => s.connecting);
  const test = useFireshare((s) => s.testConnection);
  const cancelConnect = useFireshare((s) => s.cancelConnect);

  useEffect(() => {
    useFireshare
      .getState()
      .loadConfig()
      .then((c) => {
        setUrl(c.url ?? "");
        // Not over a wait for the browser, nor over how it ended while another section was open.
        const { connecting, check, testConnection } = useFireshare.getState();
        if (isConfigured(c) && connecting === null && check === null) void testConnection();
      }, toast.error);
  }, []);

  const connected = isConfigured(config);
  const urlChanged = url.trim() !== (config?.url ?? "");
  const dirty = urlChanged || token.trim() !== "";
  const reconnect = !!check && check !== "checking" && !check.ok && !!check.reconnect;
  /** Connect is offered: no server yet, another address, or the token was rejected. */
  const offerConnect = !connected || urlChanged || reconnect;
  const canConnect = offerConnect && !!url.trim() && connecting === null;

  const connect = async () => {
    // The server's address as it is stored.
    if (await useFireshare.getState().connect(url)) setUrl(useFireshare.getState().config?.url ?? "");
  };

  const disconnect = async () => {
    setAskDisconnect(false);
    try {
      setConfig(await unwrap(commands.fireshareDisconnect()));
    } catch (e) {
      toast.error(e);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      // An empty token field keeps the stored token, unless the address is another one.
      const c = await unwrap(commands.setFireshareConfig(url.trim() || null, token.trim() ? token : null));
      setConfig(c);
      setUrl(c.url ?? "");
      setToken("");
      if (isConfigured(c)) await test();
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Field
        label="Server"
        description="The address of your Fireshare, e.g. https://clips.example.com."
        stacked
      >
        <input
          className="input wide-input"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.repeat && canConnect) void connect();
          }}
          placeholder="https://"
          spellCheck={false}
          aria-label="Fireshare server URL"
          disabled={connecting !== null}
        />
      </Field>
      <div className="row settings-actions">
        {offerConnect && (
          <Button variant="primary" onClick={() => void connect()} disabled={!canConnect}>
            {connected && !urlChanged ? "Connect again" : "Connect"}
          </Button>
        )}
        {connected && !urlChanged && (
          <>
            <Button onClick={() => void test()} disabled={check === "checking" || connecting !== null}>
              Test connection
            </Button>
            <Button variant="ghost" onClick={() => setAskDisconnect(true)} disabled={connecting !== null}>
              Disconnect
            </Button>
          </>
        )}
      </div>
      {connecting === "starting" && <p className="muted">Contacting the server…</p>}
      {connecting && connecting !== "starting" && (
        <Callout>
          <p>
            Approve SteamReplay in your browser. Code: <strong className="num">{connecting.userCode}</strong>
          </p>
          <div className="row">
            <Button size="sm" onClick={() => void openLink(connecting.verificationUrl)}>
              Open again
            </Button>
            <Button size="sm" variant="ghost" onClick={cancelConnect}>
              Cancel
            </Button>
          </div>
        </Callout>
      )}
      {check === "checking" && <p className="muted">Connecting…</p>}
      {check && check !== "checking" && (
        <Callout tone={check.ok ? "info" : "danger"}>
          {check.ok ? (
            `Connected as ${check.user}.`
          ) : (
            <>
              {check.message} <CopyError message={check.message} details={check.details} />
            </>
          )}
        </Callout>
      )}
      <YouAre />
      <details className="settings-advanced folded">
        <summary>
          <ChevronRight size={14} aria-hidden />
          Advanced: paste an API token
        </summary>
        <Field
          label="API token"
          description="For servers without Connect. Create one in Fireshare under Settings → Security → API tokens."
          stacked
        >
          <div className="row">
            <input
              className="input wide-input"
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={config?.hasToken ? "•••••••• saved" : "fsk_…"}
              spellCheck={false}
              autoComplete="off"
              aria-label="Fireshare API token"
            />
          </div>
        </Field>
        <div className="row settings-actions">
          <Button onClick={() => void save()} disabled={!dirty || saving || connecting !== null}>
            Save
          </Button>
        </div>
      </details>
      {/* The second click of a double-click on Disconnect lands outside: it must not answer. */}
      <Modal open={askDisconnect} onClose={() => setAskDisconnect(false)} title="Disconnect from Fireshare?" className="confirm-modal" keepOnOutsideClick>
        <p className="break">
          This deletes SteamReplay's token on <strong>{config?.url}</strong>. It can't be undone: to upload again, you have to connect again.
        </p>
        <p>Clips on Fireshare stay there.</p>
        <div className="modal-actions">
          <Button onClick={() => setAskDisconnect(false)}>Cancel</Button>
          <Button variant="danger" onClick={() => void disconnect()}>
            Disconnect
          </Button>
        </div>
      </Modal>
    </>
  );
}
