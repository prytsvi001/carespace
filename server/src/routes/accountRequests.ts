// server/src/routes/accountRequests.ts
// Peekviewer Team — "New account request" (created from Inbox's "New
// Account Request" view). The handler — Sandra Moore since Anna Bilous left
// at the end of Nov 2026 — is the sole recipient; there's no receiverId
// param, this always resolves to her account. Creates a structured
// AccountRequest (status + comment thread, shown in the References tab)
// plus a companion InboxMessage so it also lands in her regular Inbox —
// same split QAAgentReport/SalaryRecord use elsewhere in this app. Sandra
// Moore/Victoria Davis (role head/lead) can both set status and add
// comments; everyone else with References visible sees it read-only.
// Deleting is per-side (see DELETE /:id): removing a request from the
// managers' queue never removes it from the requester's own list, and vice
// versa.
import { Router, Request, Response } from 'express';
import prisma from '../prisma';
import { requireAuth, requirePeekviewerTeam } from '../middleware/auth';
import { sendTelegramMessage, CARESPACE_URL } from '../telegram';

const router = Router();
router.use(requireAuth);
router.use(requirePeekviewerTeam);

const STATUSES = ['open', 'in_progress', 'done'] as const;
// Receives every new account request (Inbox + Telegram). Was Anna Bilous
// until she left at the end of Nov 2026; her old requests keep her name.
const HANDLER_EMAIL = 'oleksandra_kraichynska@struktura.io'; // Sandra Moore

type Comment = { id: string; authorName: string; text: string; createdAt: string };

function parseComments(raw: string): Comment[] {
  try { return JSON.parse(raw); } catch { return []; }
}

async function getHandler() {
  return prisma.user.findUnique({ where: { email: HANDLER_EMAIL } });
}

function isHandlerOrAdmin(me: Express.User, handlerId: string): boolean {
  return me.id === handlerId || me.peekviewerAdmin === true;
}

// Same rights as the handler: set status, comment, archive, delete.
function canManage(me: Express.User, handlerId: string): boolean {
  return me.id === handlerId || me.role === 'head' || me.role === 'lead';
}

function formatRequest(r: {
  id: string; requesterId: string; requesterName: string; content: string; status: string;
  comments: string; archived: boolean; createdAt: Date; updatedAt: Date;
}) {
  return {
    id: r.id,
    requesterId: r.requesterId,
    requesterName: r.requesterName,
    content: r.content,
    status: r.status,
    comments: parseComments(r.comments),
    archived: r.archived,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

// GET /api/account-requests — the full queue. Handler or peekviewerAdmin
// only. Excludes anything a manager deleted from this queue (see DELETE /:id).
router.get('/', async (req: Request, res: Response) => {
  try {
    const me = req.user as Express.User;
    const handler = await getHandler();
    if (!handler) return res.status(500).json({ error: 'Account request handler not found' });
    if (!isHandlerOrAdmin(me, handler.id)) return res.status(403).json({ error: 'Not permitted' });

    const requests = await prisma.accountRequest.findMany({ where: { deletedByAdmin: false }, orderBy: { createdAt: 'desc' } });
    res.json(requests.map(formatRequest));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch account requests' });
  }
});

// GET /api/account-requests/sent — requests the caller themselves sent,
// minus anything the caller deleted from their own list.
router.get('/sent', async (req: Request, res: Response) => {
  try {
    const me = req.user as Express.User;
    const requests = await prisma.accountRequest.findMany({
      where: { requesterId: me.id, deletedByRequester: false },
      orderBy: { createdAt: 'desc' },
    });
    res.json(requests.map(formatRequest));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch sent account requests' });
  }
});

// POST /api/account-requests — any Peekviewer team member, always targets the handler
router.post('/', async (req: Request, res: Response) => {
  try {
    const me = req.user as Express.User;
    const { content } = req.body as { content?: string };
    if (!content?.trim()) return res.status(400).json({ error: 'content is required' });

    const handler = await getHandler();
    if (!handler) return res.status(500).json({ error: 'Account request handler not found' });

    const request = await prisma.accountRequest.create({
      data: { requesterId: me.id, requesterName: me.name, content: content.trim() },
    });

    let messageId: string | undefined;
    if (handler.id !== me.id) {
      const message = await prisma.inboxMessage.create({
        data: {
          senderId: me.id, receiverId: handler.id, type: 'account_request',
          subject: 'New account request', content: content.trim(),
        },
      });
      messageId = message.id;
      if (handler.telegramChatId) {
        await sendTelegramMessage(
          handler.telegramChatId,
          `Вам залишили новий запит на створення акаунту від ${me.name}. Перегляньте деталі в CareSpace: ${CARESPACE_URL}`
        );
      }
    }

    if (messageId) {
      await prisma.accountRequest.update({ where: { id: request.id }, data: { inboxMessageId: messageId } });
    }

    return res.status(201).json(formatRequest(request));
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to create account request' });
  }
});

// PATCH /api/account-requests/:id — the handler, or Sandra Moore/Victoria
// Davis (role head/lead). Body: { status?, comment?, archived? }
router.patch('/:id', async (req: Request, res: Response) => {
  try {
    const me = req.user as Express.User;
    const handler = await getHandler();
    if (!handler || !canManage(me, handler.id)) return res.status(403).json({ error: 'Not permitted' });

    const { status, comment, archived } = req.body as { status?: string; comment?: string; archived?: boolean };
    if (status !== undefined && !STATUSES.includes(status as (typeof STATUSES)[number])) {
      return res.status(400).json({ error: 'status must be open, in_progress, or done' });
    }

    const existing = await prisma.accountRequest.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Not found' });

    const comments = parseComments(existing.comments);
    if (comment?.trim()) {
      comments.push({ id: `${Date.now()}`, authorName: me.name, text: comment.trim(), createdAt: new Date().toISOString() });
    }

    const updated = await prisma.accountRequest.update({
      where: { id: req.params.id },
      data: {
        ...(status !== undefined ? { status } : {}),
        ...(archived !== undefined ? { archived } : {}),
        comments: JSON.stringify(comments),
      },
    });

    // Notify the requester exactly once, on the transition into "done" —
    // not on every subsequent comment/archive edit to an already-done request.
    if (status === 'done' && existing.status !== 'done' && existing.requesterId !== me.id) {
      const requester = await prisma.user.findUnique({ where: { id: existing.requesterId } });
      if (requester?.telegramChatId) {
        await sendTelegramMessage(
          requester.telegramChatId,
          `Ваш запит на створення акаунту (New Account Request) вже виконаний. Перегляньте деталі в CareSpace: ${CARESPACE_URL}`
        );
      }
    }

    res.json(formatRequest(updated));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update account request' });
  }
});

// DELETE /api/account-requests/:id — handler/Sandra Moore/Victoria Davis delete
// from the managers' queue, the original requester deletes their own copy;
// same per-side soft-delete pattern as Boost (see deletedByRequester/
// deletedByAdmin on the model) so removing it from one side never removes
// it from the other. The row is only actually deleted once both sides have
// removed their copy.
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const me = req.user as Express.User;
    const handler = await getHandler();
    if (!handler) return res.status(500).json({ error: 'Account request handler not found' });

    const existing = await prisma.accountRequest.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Not found' });

    const manager = canManage(me, handler.id);
    const isOwner = existing.requesterId === me.id;
    if (!manager && !isOwner) return res.status(403).json({ error: 'Not permitted' });

    // A non-manager can only ever be deleting their own copy. A manager who
    // is also the requester defaults to deleting from the shared queue,
    // unless the client says this delete came from their own "sent" list
    // (scope: 'requester').
    const { scope } = req.body as { scope?: 'requester' | 'admin' };
    const asRequester = !manager || (isOwner && scope === 'requester');

    const deletedByRequester = asRequester ? true : existing.deletedByRequester;
    const deletedByAdmin = asRequester ? existing.deletedByAdmin : true;

    if (deletedByRequester && deletedByAdmin) {
      await prisma.accountRequest.delete({ where: { id: existing.id } });
    } else {
      await prisma.accountRequest.update({ where: { id: existing.id }, data: { deletedByRequester, deletedByAdmin } });
    }

    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to delete account request' });
  }
});

export default router;
