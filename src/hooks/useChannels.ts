import { useEffect, useState } from 'react';
import { db, collection, query, orderBy, onSnapshot, where, Timestamp, limit } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/error-handler';

export interface Channel {
  id: string;
  name: string;
  type: 'public' | 'private';
  orgCode: string;
  memberIds?: string[];
  createdBy: string;
  createdAt: Timestamp;
}

export function useChannels(orgCode?: string, userId?: string) {
  const [channels, setChannels] = useState<Channel[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!orgCode || !userId) return;

    const publicQuery = query(
      collection(db, 'channels'),
      where('orgCode', '==', orgCode),
      where('type', '==', 'public'),
      orderBy('createdAt', 'desc'),
      limit(50)
    );

    const privateQuery = query(
      collection(db, 'channels'),
      where('orgCode', '==', orgCode),
      where('type', '==', 'private'),
      where('memberIds', 'array-contains', userId),
      orderBy('createdAt', 'desc'),
      limit(50)
    );

    let publicChannels: Channel[] = [];
    let privateChannels: Channel[] = [];

    const updateState = () => {
      const combined = [...publicChannels, ...privateChannels].sort((a, b) => 
        b.createdAt.toMillis() - a.createdAt.toMillis()
      );
      setChannels(combined);
      setLoading(false);
    };

    const unsubPublic = onSnapshot(publicQuery, (snapshot) => {
      publicChannels = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Channel));
      updateState();
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'channels/public');
      setLoading(false);
    });

    const unsubPrivate = onSnapshot(privateQuery, (snapshot) => {
      privateChannels = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Channel));
      updateState();
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'channels/private');
      setLoading(false);
    });

    return () => {
      unsubPublic();
      unsubPrivate();
    };
  }, [orgCode, userId]);

  return { channels, loading };
}
