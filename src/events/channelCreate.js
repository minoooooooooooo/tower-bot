import { applyCreationRules } from '../services/exile.js';
import { applyGraveyardCreationRules } from '../services/graveyard.js';
import { applyMuteRules } from '../services/moderation.js';
import { applyQuizCreationRules } from '../services/quiz.js';

/**
 * A channel created after setup must not become a loophole. Every service
 * applies its own rules and swallows failures, so chat is never blocked by a
 * permission problem.
 */
export default {
  name: 'channelCreate',
  async execute(channel) {
    if (!channel?.guild) return;

    await applyCreationRules(channel);
    await applyGraveyardCreationRules(channel);
    await applyQuizCreationRules(channel);
    await applyMuteRules(channel);
  },
};
