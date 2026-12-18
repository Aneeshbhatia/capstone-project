import { useCallback, useEffect, useState } from 'react';
import { request } from '../lib/api.js';

export default function useServiceCatalog() {
  const [services, setServices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const result = await request('/services');
      if (!Array.isArray(result)) throw new Error('The service catalog returned an invalid response.');
      setServices(result.filter((service) => service && typeof service.name === 'string' && service.isActive !== false));
      setError('');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { services, loading, error, refresh };
}
