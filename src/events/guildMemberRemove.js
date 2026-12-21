import { createLogger } from '../lib/logger.js';
import { sendExileLog } from '../services/exile.js';
import { getActiveExile, releaseActiveExile } from '../services/exile-store.js';
import {
  getActiveGraveyard,
  releaseActiveGraveyard,
} from '../services/graveyard-store.js';

const logger = createLogger('exile');
const graveyardLogger = createLogger('graveyard');

/**
 * Roles disappear with the member, so leaving the server ends the exile. The
 * row is released automatically; otherwise `/exile-list` would keep showing
 * someone who is no longer here.
 */
export default {
  name: 'guildMemberRemove',
  async execute(member, client) {
    if (!member?.guild) return;

    try {
      const active = getActiveExile(member.guild.id, member.id);

      if (active) {
        releaseActiveExile({
          guildId: member.guild.id,
          userId: member.id,
          releasedBy: client?.user?.id ?? null,
          reason: 'العضو طلع من السيرفر',
        });

        await sendExileLog(member.guild, {
          type: 'release',
          userId: member.id,
          actorId: client?.user?.id ?? active.createdBy,
          level: active.level,
          roleId: active.roleId,
          reason: 'العضو طلع من السيرفر (رفع تلقائي)',
          at: active.createdAt,
          releasedAt: Date.now(),
          footer: 'تلقائي: العضو ما عاد موجود في السيرفر',
        });
      }
    } catch (error) {
      logger.error(`Could not release the exile of ${member.id} after they left`, error);
    }

    try {
      const activeGrave = getActiveGraveyard(member.guild.id, member.id);

      if (activeGrave) {
        releaseActiveGraveyard({
          guildId: member.guild.id,
          userId: member.id,
          releasedBy: client?.user?.id ?? null,
          reason: 'العضو طلع من السيرفر',
        });
      }
    } catch (error) {
      graveyardLogger.error(
        `Could not release the graveyard record of ${member.id} after they left`,
        error,
      );
    }
  },
};
