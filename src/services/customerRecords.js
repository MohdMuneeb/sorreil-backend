const { prisma, id, newest, atomic, found, scope } = require('./common');
const { attachment } = require('./shipping');

function activity(tx, customerId, actorId, action, details) {
  return tx.customerActivity.create({ data: { customerId, actorId, action, details } });
}

function notification(tx, customerId, eventKey, title, message, context = {}) {
  return tx.notification.create({ data: { customerId, eventKey, title, message,
    product: '', weight: 0, estimatedCharges: 0, ...context } });
}

function fileData(category, file) {
  const bytes = attachment(file);
  return { category, name: file.name.replace(/[\\/\r\n\x00-\x1f]/g, '_'),
    contentType: file.contentType, size: bytes.length, data: bytes };
}

const fileFields = { id: true, category: true, name: true, contentType: true, size: true, createdAt: true };
function fileView(file) {
  return { ...file, url: '/api/files/' + file.id };
}

async function files(where) {
  return (await prisma.privateFile.findMany({ where, select: fileFields, orderBy: newest })).map(fileView);
}

async function downloadFile(fileId, user) {
  return found(await prisma.privateFile.findFirst({ where: { id: fileId, ...scope(user),
    ...(user.role === 'CUSTOMER' && { packageId: null }),
  } }), 'File not found.');
}

async function notes(customerId) {
  return prisma.staffNote.findMany({ where: { customerId }, orderBy: newest });
}

async function modifyNote(customerId, user, action, noteId, text) {
  return atomic(async tx => {
    found(await tx.customer.findUnique({ where: { id: customerId }, select: { id: true } }));
    const where = { id: noteId, customerId, authorId: user.id };
    let note;
    if (action === 'created') note = await tx.staffNote.create({ data: { customerId, authorId: user.id, text } });
    if (action === 'edited') note = await tx.staffNote.update({ where, data: { text } });
    if (action === 'deleted') note = await tx.staffNote.delete({ where });
    await activity(tx, customerId, user.id, 'Staff note ' + action, { noteId: note.id });
    return note;
  });
}

async function sendCustomerMessage(customerId, user, { title, message }) {
  return atomic(async tx => {
    found(await tx.customer.findUnique({ where: { id: customerId }, select: { id: true } }));
    const note = await notification(tx, customerId, id('STAFF'), title, message);
    await activity(tx, customerId, user.id, 'Notification sent', { notificationId: note.id });
    return note;
  });
}

module.exports = { activity, notification, fileData, files, downloadFile, notes, modifyNote, sendCustomerMessage };
