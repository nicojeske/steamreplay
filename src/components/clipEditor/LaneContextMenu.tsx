import { useRef } from "react";
import { DropdownMenu } from "radix-ui";
import { ChevronRight } from "lucide-react";
import type { MenuEntry, MenuItem } from "../../lib/laneGeometry";
import { Kbd } from "../ui/misc";

/** Where a right-click landed and what the menu there offers. */
export type LaneMenu = { x: number; y: number; entries: MenuEntry[] };

/** How long a field-opening entry waits for the menu to hand focus back before it runs anyway. */
const AFTER_MENU_FALLBACK_MS = 120;

type Props = {
  menu: LaneMenu | null;
  onClose: () => void;
  /** An entry was picked (`item`: the Speaker, for Move to Speaker). Entries that open the text field run once the menu is gone. */
  onPick: (id: MenuEntry["id"], item?: MenuItem) => void;
};

/** Entries that open the lane's text field: the menu's focus handling must not steal it back. */
const OPENS_FIELD = new Set<MenuEntry["id"]>(["edit", "insert", "add"]);

/**
 * The Speaker tracks' right-click menu, opened at the pointer. Esc and a click away close it. A text
 * field an entry opens only opens once the menu is gone: the closing menu would otherwise move focus
 * back to where it came from and the field, blurring at once, would close (Fireshare's 98f2ee31).
 */
export function LaneContextMenu({ menu, onClose, onPick }: Props) {
  const later = useRef<(() => void) | null>(null);
  const flush = () => {
    const fn = later.current;
    later.current = null;
    fn?.();
  };
  const pick = (id: MenuEntry["id"], item?: MenuItem) => {
    if (!OPENS_FIELD.has(id)) return onPick(id, item);
    later.current = () => onPick(id, item);
    window.setTimeout(flush, AFTER_MENU_FALLBACK_MS);
  };
  return (
    <DropdownMenu.Root open={menu !== null} onOpenChange={(o) => !o && onClose()} modal>
      <DropdownMenu.Trigger asChild>
        <span aria-hidden className="lane-menu-anchor" style={{ left: menu?.x ?? 0, top: menu?.y ?? 0 }} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="popover menu"
          align="start"
          side="bottom"
          sideOffset={0}
          collisionPadding={8}
          aria-label="Track menu"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            flush();
          }}
          onContextMenu={(e) => e.preventDefault()}
        >
          {menu?.entries.map((en) =>
            en.submenu ? (
              <DropdownMenu.Sub key={en.id}>
                <DropdownMenu.SubTrigger className="menu-item" disabled={en.disabled}>
                  <span>{en.label}</span>
                  <Keys>{en.key}</Keys>
                  <ChevronRight size={14} />
                </DropdownMenu.SubTrigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.SubContent className="popover menu" sideOffset={4} collisionPadding={8}>
                    {en.submenu.map((it) => (
                      <DropdownMenu.Item key={it.id} className="menu-item" disabled={it.disabled} onSelect={() => pick(en.id, it)}>
                        <span>{it.label}</span>
                        <Keys>{it.key}</Keys>
                      </DropdownMenu.Item>
                    ))}
                  </DropdownMenu.SubContent>
                </DropdownMenu.Portal>
              </DropdownMenu.Sub>
            ) : (
              <DropdownMenu.Item key={en.id} className="menu-item" disabled={en.disabled} onSelect={() => pick(en.id)}>
                <span>{en.label}</span>
                <Keys>{en.key}</Keys>
              </DropdownMenu.Item>
            ),
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const Keys = ({ children }: { children: string }) => (children ? <span className="menu-keys"><Kbd>{children}</Kbd></span> : <span className="menu-keys" />);
