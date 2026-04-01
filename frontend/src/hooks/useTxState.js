import { useCallback, useState } from 'react';

export function useTxState() {
  const [tx, setTx] = useState({ status: 'idle', message: '' });

  const execute = useCallback(async (fn) => {
    try {
      await fn((message) => setTx({ status: 'pending', message }));
      return true;
    } catch (err) {
      setTx({ status: 'error', message: err.reason || err.message || 'Transaction failed' });
      return false;
    }
  }, []);

  const setSuccess = useCallback((message) => {
    setTx({ status: 'success', message });
  }, []);

  const reset = useCallback(() => {
    setTx({ status: 'idle', message: '' });
  }, []);

  return { tx, execute, setSuccess, reset, isPending: tx.status === 'pending' };
}
