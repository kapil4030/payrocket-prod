import { Redirect } from 'expo-router';
import React from 'react';
import { ActivityIndicator, View } from 'react-native';

import { useSession } from '@/lib/session-context';
import { Colors } from '@/lib/theme';

export default function Index() {
  const session = useSession();
  if (session.status === 'loading') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.paper }}>
        <ActivityIndicator color={Colors.navy} size="large" />
      </View>
    );
  }
  return <Redirect href={session.status === 'signed_in' ? '/(tabs)/home' : '/sign-in'} />;
}
