import { MessageFlags } from 'discord.js';
import { CommandContext } from '../lib/context.js';
import { createLogger } from '../lib/logger.js';
import { infoReply } from '../lib/replies.js';
import { runCommand } from '../lib/run-command.js';
import { EXPORT_BUTTON_PREFIX, handleExportInteraction } from '../services/report-runner.js';
import {
  CHARACTER_PAGE_PREFIX,
  handleCharacterPageInteraction,
} from '../services/character-display.js';
import { GRAVEYARD_PREFIX, handleGraveyardButton } from '../services/graveyard-panel.js';
import { GAME_STORE_PREFIX, handleGameStoreButton } from '../services/game-store-buttons.js';
import { QUIZ_PREFIX, handleQuizComponent } from '../services/quiz.js';
import { RENTAL_PREFIX, handleRentalButton } from '../services/rental-buttons.js';
import { TIMER_BUTTON_PREFIX, handleTimerButton } from '../services/timers.js';
import {
  TICKET_PREFIX,
  handleTicketButton,
  handleTicketModal,
} from '../services/ticket.js';
import {
  STORE_COMING_SOON_BODY,
  STORE_COMING_SOON_TITLE,
  storeOpenFor,
} from '../services/store-access.js';

const logger = createLogger('interaction');

export default {
  name: 'interactionCreate',
  async execute(interaction, client) {
    if (interaction.isButton()) {
      if (String(interaction.customId) === 'store:launch') {
        const actor = interaction.memberPermissions ?? interaction.member;

        if (!storeOpenFor(interaction.guildId, actor)) {
          await interaction
            .reply({
              ...infoReply(STORE_COMING_SOON_TITLE, STORE_COMING_SOON_BODY),
              flags: MessageFlags.Ephemeral,
            })
            .catch(() => null);
          return;
        }

        try {
          await interaction.launchActivity();
        } catch (error) {
          logger.error('Store activity launch failed', error);

          if (!interaction.replied && !interaction.deferred) {
            await interaction
              .reply({
                content:
                  'تطبيق المتجر مو جاهز بعد. خلّ أحد المشرفين يكمّل تفعيله.',
                flags: MessageFlags.Ephemeral,
              })
              .catch(() => null);
          }
        }

        return;
      }

      if (String(interaction.customId).startsWith(EXPORT_BUTTON_PREFIX)) {
        try {
          await handleExportInteraction(interaction);
        } catch (error) {
          logger.error(`Report export button failed for "${interaction.customId}"`, error);
        }
      } else if (String(interaction.customId).startsWith(RENTAL_PREFIX)) {
        try {
          await handleRentalButton(interaction);
        } catch (error) {
          logger.error(`Rental button failed for "${interaction.customId}"`, error);
        }
      } else if (String(interaction.customId).startsWith(TIMER_BUTTON_PREFIX)) {
        try {
          await handleTimerButton(interaction);
        } catch (error) {
          logger.error(`Timer button failed for "${interaction.customId}"`, error);
        }
      } else if (String(interaction.customId).startsWith(GRAVEYARD_PREFIX)) {
        try {
          await handleGraveyardButton(interaction);
        } catch (error) {
          logger.error(`Graveyard button failed for "${interaction.customId}"`, error);
        }
      } else if (String(interaction.customId).startsWith(QUIZ_PREFIX)) {
        try {
          await handleQuizComponent(interaction, client);
        } catch (error) {
          logger.error(`Quiz button failed for "${interaction.customId}"`, error);
        }
      } else if (String(interaction.customId).startsWith(`${CHARACTER_PAGE_PREFIX}:`)) {
        try {
          await handleCharacterPageInteraction(interaction, client);
        } catch (error) {
          logger.error(`Character page button failed for "${interaction.customId}"`, error);
        }
      } else if (String(interaction.customId).startsWith(TICKET_PREFIX)) {
        try {
          await handleTicketButton(interaction);
        } catch (error) {
          logger.error(`Ticket button failed for "${interaction.customId}"`, error);
        }
      } else if (String(interaction.customId).startsWith(GAME_STORE_PREFIX)) {
        try {
          await handleGameStoreButton(interaction);
        } catch (error) {
          logger.error(`Game store button failed for "${interaction.customId}"`, error);
        }
      } else if (String(interaction.customId).startsWith('auction:')) {
        try {
          const command = client.commands.get('auction');

          if (command?.handleButton) await command.handleButton(interaction, client);
        } catch (error) {
          logger.error(`Auction button failed for "${interaction.customId}"`, error);
        }
      }

      return;
    }

    if (typeof interaction.isStringSelectMenu === 'function' && interaction.isStringSelectMenu()) {
      if (String(interaction.customId).startsWith(QUIZ_PREFIX)) {
        try {
          await handleQuizComponent(interaction, client);
        } catch (error) {
          logger.error(`Quiz select failed for "${interaction.customId}"`, error);
        }
      }

      return;
    }

    if (interaction.isAutocomplete()) {
      const command = client.commands.get(interaction.commandName);

      if (!command?.autocomplete) return;

      try {
        await command.autocomplete(interaction, client);
      } catch (error) {
        logger.error(`Autocomplete for "${interaction.commandName}" failed`, error);
      }

      return;
    }

    if (interaction.isModalSubmit()) {
      if (String(interaction.customId).startsWith(`${CHARACTER_PAGE_PREFIX}:`)) {
        try {
          await handleCharacterPageInteraction(interaction, client);
        } catch (error) {
          logger.error(`Character page modal failed for "${interaction.customId}"`, error);
        }

        return;
      }

      if (String(interaction.customId).startsWith(TICKET_PREFIX)) {
        try {
          await handleTicketModal(interaction);
        } catch (error) {
          logger.error(`Ticket modal failed for "${interaction.customId}"`, error);
        }

        return;
      }

      const [commandName] = interaction.customId.split(':');
      const command = client.commands.get(commandName);

      if (!command?.modal) {
        logger.warn(`Received a modal nobody handles: "${interaction.customId}"`);
        return;
      }

      try {
        await command.modal(interaction, client);
      } catch (error) {
        logger.error(`Modal "${interaction.customId}" failed`, error);
      }

      return;
    }

    if (!interaction.isChatInputCommand()) return;

    const command = client.commands.get(interaction.commandName);

    if (!command) {
      logger.warn(`Received unknown slash command "${interaction.commandName}"`);
      return;
    }

    const ctx = new CommandContext({ client, command, interaction });
    await runCommand(command, ctx);
  },
};
