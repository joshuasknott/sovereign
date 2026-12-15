import { T } from "gt-react";
import { cn } from "~/lib/utils";

import { CommandBlock } from "./CommandBlock";

export function InstallT3Commands({
  command,
  className,
}: {
  readonly command: string;
  readonly className?: string;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      <p className="text-xs text-muted-foreground">
        <T>
          Follow the{" "}
          <a
            className="underline"
            href="https://github.com/joshuasknott/sovereign/blob/main/docs/sovereign/quickstart.md"
            target="_blank"
            rel="noreferrer"
          >
            Sovereign setup guide
          </a>{" "}
          on the other computer, then run this command.
        </T>
      </p>
      <CommandBlock command={command} />
    </div>
  );
}
