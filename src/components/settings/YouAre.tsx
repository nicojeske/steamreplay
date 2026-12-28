import { useEffect, useState } from "react";
import { commands, type Person, type You } from "../../bindings";
import { errorMessage, IpcError, unwrap } from "../../lib/ipc";
import { fireshareCall, useConnectedServer, useFireshare } from "../../state/fireshare";
import { toast } from "../../state/toasts";
import { Field } from "../ui/Field";

const NOBODY = "";

/** The Persons of one connection, or why it gave none. */
type Listed = { connection: number; persons: Person[] | null; problem: string | null; rejected?: boolean };

/** The Person on Fireshare who records on this PC. A choice stays, with its last known name, while Fireshare isn't connected. */
export function YouAre() {
  const server = useConnectedServer();
  const connection = useFireshare((s) => s.connection);
  /** `undefined` until loaded. */
  const [you, setYou] = useState<You | null | undefined>(undefined);
  const [answer, setAnswer] = useState<Listed | null>(null);

  useEffect(() => {
    let current = true;
    const load = async () => {
      const show = (stored: You | null) => current && setYou(stored);
      show(await unwrap(commands.getYouAre()));
      if (!server) return;
      try {
        const { persons } = await fireshareCall(commands.fireshareOptions());
        // The list may have brought a new name.
        show(await unwrap(commands.getYouAre()));
        if (current) setAnswer({ connection, persons, problem: null });
      } catch (e) {
        const rejected = e instanceof IpcError && e.kind === "tokenRejected";
        if (current) setAnswer({ connection, persons: null, problem: errorMessage(e), rejected });
      }
    };
    load().catch(toast.error);
    return () => {
      current = false;
    };
  }, [server, connection]);

  const choose = async (id: string) => {
    try {
      await unwrap(commands.setYouAre(listed?.persons?.find((p) => `${p.id}` === id) ?? null));
      setYou(await unwrap(commands.getYouAre()));
    } catch (e) {
      toast.error(e);
    }
  };

  const listed = server && answer?.connection === connection ? answer : null;
  const persons = listed?.persons ?? [];
  const chosen = you && persons.find((p) => p.id === you.personId && p.name === you.name);
  /** Chosen, but not one of `persons`: not connected, not loaded yet, or gone from Fireshare. */
  const missing = you && !chosen ? you : null;

  let note: string | null = null;
  if (!server) note = you ? "Connect to Fireshare to choose someone else." : "Connect to Fireshare to choose.";
  else if (!listed) note = "Loading the people on Fireshare…";
  // The connection's box above says that the token was rejected, and why.
  else if (listed.rejected) note = you ? "Connect again to choose someone else." : "Connect again to choose.";
  else if (listed.problem) note = listed.problem;
  else if (persons.length === 0) note = missing ? `This Fireshare lists nobody. Your lines keep the name ${missing.name}.` : "This Fireshare lists nobody.";
  else if (missing) note = `${missing.name} is no longer a person on this Fireshare. Your lines keep the name until you choose someone else.`;

  return (
    <Field
      label="You are"
      description={
        <>
          Names what your microphone picked up in the transcripts of Nightcap's recordings. Until you choose, those lines say Recorder.
          {note && <span className="you-are-note">{note}</span>}
        </>
      }
    >
      <select
        className="select"
        aria-label="You are"
        value={you ? `${you.personId}` : NOBODY}
        disabled={you === undefined || (!you && persons.length === 0)}
        onChange={(e) => void choose(e.target.value)}
      >
        <option value={NOBODY}>Not set</option>
        {missing && <option value={`${missing.personId}`}>{missing.name}</option>}
        {persons
          .filter((p) => p.id !== missing?.personId)
          .map((p) => (
            <option key={p.id} value={`${p.id}`}>
              {p.name}
            </option>
          ))}
      </select>
    </Field>
  );
}
