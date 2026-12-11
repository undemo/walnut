import { Cancellation } from "@leaf/native";
import type { LiveSession } from "./engines.ts";
import { delivery, discard } from "./frames.ts";

/** Wait for a usable checkpoint in the replacement before replaying pending edits. */
export class Rebuild {
	private token: InstanceType<typeof Cancellation> | undefined;

	cancel() {
		this.token?.cancel();
		this.token = undefined;
	}

	async finish(
		session: LiveSession,
		revision: number,
		canCatchUp: (page: number) => boolean,
	) {
		const token = new Cancellation();
		this.token = token;
		try {
			while (this.token === token) {
				const packet = await session.next(token);
				if (!packet) return;
				const data = delivery.parse(packet.data);
				if (
					(data.kind === "frame" && data.frame.revision === revision) ||
					(data.kind === "page" &&
						data.revision === revision &&
						canCatchUp(data.page.index))
				)
					return packet;
				discard(packet);
			}
		} finally {
			if (this.token === token) this.token = undefined;
		}
	}
}
