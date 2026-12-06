import {
  ClientTransaction,
  fetchXDocument
} from 'x-client-transaction-id';

let pending;

export function prepareTransactionId() {
  if (!pending) {
    pending = (async () => {
      const document = await fetchXDocument();
      return ClientTransaction.create(document);
    })().catch(error => {
      pending = undefined;
      throw new Error(
        'Transaction initialization failed',
        {cause: error}
      );
    });
  }
  return pending;
}

export async function generateTransactionId(method, path) {
  const transaction = await prepareTransactionId();
  return transaction.generateTransactionId(method, path);
}
