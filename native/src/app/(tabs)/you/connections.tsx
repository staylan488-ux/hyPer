import { presentChoices } from '~/lib/choices';
import { Stack, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, RefreshControl, Share, View } from 'react-native';
import Animated from 'react-native-reanimated';

import {
  formatAgentActionDetail,
  formatAgentActionTitle,
  type AgentAction,
} from '@/lib/agentActions';
import { agentDetail, MCP_SERVER_URL, MCP_SETUP_PROMPT, type AgentGrant } from '@/lib/agentGrants';
import { onAppVisible } from '@/lib/appVisibility';
import { whoopSyncMessage, whoopSyncedLabel } from '@/lib/whoopStatus';
import { useAppStore } from '@/stores/appStore';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { FormNote, ToggleRow } from '~/components/Form';
import { Label } from '~/components/Label';
import { Hairline, Row } from '~/components/Row';
import { Section } from '~/components/Section';
import { SwipeRow } from '~/components/SwipeRow';
import { TabScroll } from '~/components/TabScroll';
import { announce, speak, useAnnounce, useLargeText } from '~/lib/accessibility';
import { useCurrentDayKey } from '~/lib/accountData';
import { useEarlyAccess } from '~/lib/earlyAccess';
import { haptics } from '~/lib/haptics';
import { rowEnter, rowExit, rowLayout } from '~/lib/motion';
import {
  connectOrSyncHealth,
  connectWhoop,
  disconnectAgent,
  loadAgentActions,
  loadAgentGrants,
  saveAgentAccess,
  stopHealthSync,
  undoRecentAgentAction,
  useAgentActionsStore,
  useAgentGrantsStore,
  useHealthStore,
  usePullRefresh,
  useWeightStore,
} from '~/lib/you';

import { copyText } from '../../../../modules/hyper-view';

/**
 * AI agents (remote MCP via OAuth 2.1), recent agent activity with 1-tap Undo,
 * WHOOP (workouts and recovery stats) and Apple Health (body weight). WHOOP
 * is an early feature: WHOOP lets an unreviewed app connect only a few people,
 * so only the accounts from before public sign-up see it, and anyone already
 * connected keeps it to sync or disconnect.
 */
export default function ConnectionsScreen() {
  const early = useEarlyAccess();
  const connected = useAppStore((state) => Boolean(state.whoopConnection));
  const { refreshing, refresh } = usePullRefresh(async () => {
    await Promise.allSettled([
      loadAgentGrants(),
      loadAgentActions(),
      early || connected ? useAppStore.getState().fetchWhoopConnection() : Promise.resolve(),
    ]);
  });
  return (
    <>
      <Stack.Screen options={{ title: 'Connections' }} />
      <TabScroll refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}>
        <Agents />
        <RecentAgentActivity />
        {early || connected ? <Whoop /> : null}
        <Health />
      </TabScroll>
    </>
  );
}

function Agents() {
  const grants = useAgentGrantsStore((state) => state.grants);
  const loading = useAgentGrantsStore((state) => state.loading);
  const failed = useAgentGrantsStore((state) => state.failed);
  const todayKey = useCurrentDayKey();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [copied, setCopied] = useState<'prompt' | 'address' | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useFocusEffect(
    useCallback(() => {
      void loadAgentGrants();
    }, []),
  );

  useEffect(() => onAppVisible(() => {
    void loadAgentGrants();
  }), []);

  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);

  const share = async (message: string) => {
    await Share.share({ message }).catch(() => {});
  };

  const copy = async (item: 'prompt' | 'address') => {
    const text = item === 'prompt' ? MCP_SETUP_PROMPT : MCP_SERVER_URL;
    if (!(await copyText(text))) return share(text);
    haptics.success();
    setCopied(item);
    announce(item === 'prompt' ? 'Setup prompt copied. Paste it into your agent.' : 'Server address copied');
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(null), 2000);
  };

  const disconnect = async (grant: AgentGrant) => {
    const ok = await disconnectAgent(grant);
    if (ok) {
      haptics.success();
      announce(`${grant.name} disconnected`);
    } else {
      haptics.error();
      Alert.alert('Not disconnected', 'Check your connection and try again.');
    }
  };

  const confirmDisconnect = (grant: AgentGrant) => {
    presentChoices(
      {
        title: `Disconnect ${grant.name}?`,
        message: 'It will no longer be able to read or log to hyPer. Anything already logged stays.',
        options: ['Disconnect', 'Cancel'],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 1,
      },
      (index) => {
        if (index === 0) void disconnect(grant);
      },
    );
  };

  const shown = grants ?? [];
  const note = failed
    ? shown.length > 0
      ? { text: 'Couldn’t refresh connected agents. Pull down to try again.', alert: true }
      : { text: 'Couldn’t load connected agents. Check your connection and try again.', alert: true }
    : grants === null && loading
      ? { text: 'Checking connected agents…' }
      : shown.some((grant) => !grant.access)
        ? { text: 'Couldn’t load access settings. Pull down to retry or swipe an agent to disconnect it.', alert: true }
        : shown.length > 0
          ? { text: 'Tap an agent to change its access. Swipe left to disconnect it.' }
          : { text: 'Sign in to choose what your agent can read or change. For manual setup, use the server address.' };

  return (
    <Section title="AI agents" style={{ marginTop: 8 }}>
      <Label style={{ overflow: 'hidden' }} layout={rowLayout}>
        <Row
          title="Setup prompt"
          detail="Paste into your coding agent"
          value={copied === 'prompt' ? 'Copied' : 'Copy'}
          onPress={() => void copy('prompt')}
          menu={[
            { title: 'Copy prompt', symbol: 'doc.on.doc', run: () => void copy('prompt') },
            { title: 'View prompt', symbol: 'doc.text', run: () => Alert.alert('Setup prompt', MCP_SETUP_PROMPT, [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Copy', onPress: () => void copy('prompt') },
            ]) },
            { title: 'Share prompt', symbol: 'square.and.arrow.up', run: () => void share(MCP_SETUP_PROMPT) },
          ]}
        />
        <Hairline />
        <Row
          title="Server address"
          detail={MCP_SERVER_URL}
          value={copied === 'address' ? 'Copied' : 'Copy'}
          onPress={() => void copy('address')}
          menu={[
            { title: 'Copy address', symbol: 'doc.on.doc', run: () => void copy('address') },
            { title: 'Share address', symbol: 'square.and.arrow.up', run: () => void share(MCP_SERVER_URL) },
          ]}
        />
        {failed && shown.length === 0 ? (
          <Animated.View entering={rowEnter} exiting={rowExit} layout={rowLayout}>
            <Hairline />
            <Row title="Try again" onPress={() => void loadAgentGrants()} />
          </Animated.View>
        ) : null}
        {shown.map((grant) => (
          <Animated.View key={grant.clientId} entering={rowEnter} exiting={rowExit} layout={rowLayout}>
            <Hairline />
            <SwipeRow
              name={grant.name}
              actions={[{ label: 'Disconnect', destructive: true, onPress: () => void disconnect(grant) }]}>
              <View>
                <Row
                  title={grant.name}
                  detail={agentDetail(grant, todayKey)}
                  value={grant.access ? (expanded === grant.clientId ? 'Done' : 'Access') : 'Disconnect'}
                  onPress={() => grant.access
                    ? setExpanded(expanded === grant.clientId ? null : grant.clientId)
                    : confirmDisconnect(grant)}
                  menu={[
                    {
                      title: 'Disconnect',
                      subtitle: 'Logged entries stay',
                      symbol: 'xmark.circle',
                      destructive: true,
                      removes: true,
                      run: () => void disconnect(grant),
                    },
                  ]}
                />
              </View>
            </SwipeRow>
            {expanded === grant.clientId ? (
              <AgentPermissions grant={grant} disconnect={() => confirmDisconnect(grant)} />
            ) : null}
          </Animated.View>
        ))}
      </Label>
      <FormNote alert={note.alert}>{note.text}</FormNote>
    </Section>
  );
}

const ACCESS_OPTIONS = [
  {
    field: 'nutrition', title: 'Food',
    message: 'Editors can save foods and meals, and log, change or delete food entries.',
    choices: [['off', 'Off'], ['read', 'Read only'], ['edit', 'Read and edit']],
  },
  {
    field: 'weight', title: 'Body weight',
    message: 'Choose how many readings to share and whether this agent can add weigh-ins. Full history with Food on also shares your height, sex, birth year and body fat.',
    choices: [['off', 'Off'], ['recent', 'Last 7 readings'], ['recent_log', 'Last 7 and log'], ['read', 'Full history'], ['edit', 'Full history and log']],
  },
  {
    field: 'workouts', title: 'Workouts',
    message: 'Programs, completed lifting sets, runs and other activities, with notes and heart rate. Editors can only correct a set’s weight, reps and effort.',
    choices: [['off', 'Off'], ['read', 'Read only'], ['edit', 'Read and edit']],
  },
  {
    field: 'programs', title: 'Program changes',
    message: 'Can create programs, and change the days, exercises, sets, reps, supersets and notes in any of them. Can’t delete a program or make one active. Undo its changes under Recent activity.',
    choices: [['off', 'Off'], ['edit', 'Create and edit']],
  },
] as const;

function AgentPermissions({ grant, disconnect }: { grant: AgentGrant; disconnect: () => void }) {
  const [saving, setSaving] = useState<string | null>(null);
  const access = grant.access;
  if (!access) return null;
  const choose = (option: typeof ACCESS_OPTIONS[number]) => {
    const { choices, field, title, message } = option;
    if (access[field] === null) {
      Alert.alert('Connect it again first', `${grant.name} was connected before hyPer shared programs. Disconnect it, then connect it again to choose this.`);
      return;
    }
    presentChoices({
      title: `${grant.name} · ${title}`,
      message,
      options: [...choices.map(([, label]) => label), 'Cancel'],
      cancelButtonIndex: choices.length,
    }, async (index) => {
      const choice = choices[index];
      if (!choice || choice[0] === access[field]) return;
      setSaving(field);
      const next = { ...access, [field]: choice[0] };
      // Programs are part of Workouts, so changing them goes off with it.
      if (next.workouts === 'off' && next.programs) next.programs = 'off';
      const ok = await saveAgentAccess(grant, next);
      setSaving(null);
      if (ok) {
        haptics.success();
        announce(`${title} access changed to ${choice[1]}`);
      } else {
        haptics.error();
        Alert.alert('Couldn’t confirm access', 'Pull down to refresh before trying again.');
      }
    });
  };
  return (
    <Animated.View entering={rowEnter} exiting={rowExit}>
      {ACCESS_OPTIONS.filter(({ field }) => field !== 'programs' || access.workouts !== 'off').map((option) => (
        <View key={option.field}>
          <Hairline />
          <Row
            title={option.title}
            value={saving === option.field ? 'Saving…' : option.choices.find(([key]) => key === (access[option.field] ?? 'off'))?.[1]}
            onPress={() => choose(option)}
            disabled={saving !== null}
          />
        </View>
      ))}
      <Hairline />
      <Row title={`Disconnect ${grant.name}`} destructive disabled={saving !== null} onPress={disconnect} />
    </Animated.View>
  );
}

const INITIAL_ACTIVITY_LIMIT = 5;

function RecentAgentActivity() {
  const actions = useAgentActionsStore((state) => state.actions);
  const failed = useAgentActionsStore((state) => state.failed);
  const undoingIds = useAgentActionsStore((state) => state.undoingIds);
  const grants = useAgentGrantsStore((state) => state.grants);
  const unit = useWeightStore((state) => state.unit);
  const todayKey = useCurrentDayKey();
  const large = useLargeText();
  const [expanded, setExpanded] = useState(false);

  useFocusEffect(
    useCallback(() => {
      void loadAgentActions();
    }, []),
  );

  useEffect(() => onAppVisible(() => {
    void loadAgentActions();
  }), []);

  const agentNamesByClientId = useMemo(
    () => new Map((grants ?? []).map((grant) => [grant.clientId, grant.name])),
    [grants],
  );

  const list = actions ?? [];
  if (!failed && list.length === 0) return null;

  const visible = expanded ? list : list.slice(0, INITIAL_ACTIVITY_LIMIT);
  const hasMore = !expanded && list.length > INITIAL_ACTIVITY_LIMIT;

  const undo = async (action: AgentAction, title: string) => {
    const result = await undoRecentAgentAction(action);
    if (result.ok) {
      haptics.success();
      announce(`${title} undone`);
    } else if (result.error) {
      haptics.error();
      Alert.alert('Not undone', result.error);
    }
  };

  return (
    <Section title="Recent activity">
      <Label style={{ overflow: 'hidden' }} layout={rowLayout}>
        {failed && list.length === 0 ? (
          <Row title="Try again" onPress={() => void loadAgentActions()} />
        ) : (
          <>
            {visible.map((action, index) => {
              const title = formatAgentActionTitle(action, unit);
              const detail = formatAgentActionDetail(action, { todayKey, agentNamesByClientId });
              const keepsMeal = action.undo_payload.kind === 'log_food' && action.undo_payload.keeps_saved_meals;
              const scope = keepsMeal ? 'Undo removes diary entries only. Saved meals stay in your library.' : null;
              const undone = Boolean(action.undone_at);
              const undoing = undoingIds.includes(action.id);
              return (
                <Animated.View key={action.id} entering={rowEnter} exiting={rowExit} layout={rowLayout}>
                  {index > 0 ? <Hairline /> : null}
                  <View
                    style={{
                      flexDirection: large ? 'column' : 'row',
                      alignItems: large ? 'flex-start' : 'center',
                      gap: 12,
                      minHeight: 60,
                      paddingVertical: 10,
                      paddingLeft: 18,
                      paddingRight: 16,
                    }}>
                    <View
                      accessible
                      accessibilityLabel={speak([title, detail, scope].filter(Boolean).join('. '))}
                      style={{ flex: large ? undefined : 1, minWidth: 0, gap: 1 }}>
                      <BlancText
                        variant={undone ? 'body' : 'bodyStrong'}
                        tone={undone ? 'graphite' : 'ink'}
                        numberOfLines={large ? undefined : 2}>
                        {title}
                      </BlancText>
                      <BlancText variant="secondary" tone="graphite" numberOfLines={large ? undefined : 2}>
                        {detail}
                      </BlancText>
                      {scope ? <BlancText variant="secondary" tone="graphite">{scope}</BlancText> : null}
                    </View>
                    {undone ? null : (
                      <Capsule
                        title="Undo"
                        variant="quiet"
                        size="small"
                        busy={undoing}
                        accessibilityLabel={`Undo ${title}`}
                        onPress={() => void undo(action, title)}
                      />
                    )}
                  </View>
                </Animated.View>
              );
            })}
            {hasMore ? (
              <Animated.View layout={rowLayout}>
                <Hairline />
                <Row title="Show all" value={`${list.length}`} onPress={() => setExpanded(true)} />
              </Animated.View>
            ) : null}
          </>
        )}
      </Label>
      {failed ? (
        <FormNote alert>
          {list.length > 0
            ? 'Couldn’t refresh recent activity. Pull down to try again.'
            : 'Couldn’t load recent activity. Check your connection and try again.'}
        </FormNote>
      ) : null}
    </Section>
  );
}

function Whoop() {
  const connection = useAppStore((state) => state.whoopConnection);
  const [action, setAction] = useState<'connect' | 'sync' | 'disconnect' | null>(null);
  const [message, setMessage] = useState<{ text: string; alert?: boolean } | null>(null);
  // How a connect, sync or disconnect ended; errors announce themselves (FormNote).
  useAnnounce(message && !message.alert ? message.text : null);

  useEffect(() => {
    void useAppStore.getState().fetchWhoopConnection();
  }, []);

  const connect = async () => {
    if (action) return;
    setAction('connect');
    setMessage(null);
    const result = await connectWhoop();
    setAction(null);
    if (!result) return;
    if (result.ok) haptics.success();
    else haptics.error();
    // The Connected row and the haptic say it worked; only a failure needs words.
    if (!result.ok) setMessage({ text: result.message, alert: true });
  };

  const sync = async () => {
    if (action) return;
    setAction('sync');
    setMessage(null);
    try {
      const result = await useAppStore.getState().syncWhoop();
      if (result) haptics.success();
      else haptics.error();
      setMessage({ text: whoopSyncMessage(result), alert: !result });
    } catch {
      haptics.error();
      setMessage({ text: 'Sync failed. Try again later.', alert: true });
    }
    setAction(null);
  };

  // Asks first in an action sheet, as Sign out does.
  const disconnect = async () => {
    if (action) return;
    const sure = await new Promise<boolean>((resolve) =>
      presentChoices(
        {
          title: 'Disconnect WHOOP?',
          message: 'Activities already imported stay in History.',
          options: ['Disconnect', 'Cancel'],
          destructiveButtonIndex: 0,
          cancelButtonIndex: 1,
        },
        (index) => resolve(index === 0),
      ),
    );
    if (!sure) return;
    setAction('disconnect');
    setMessage(null);
    try {
      await useAppStore.getState().disconnectWhoop();
      haptics.success();
    } catch {
      haptics.error();
      setMessage({ text: 'Could not disconnect WHOOP.', alert: true });
    }
    setAction(null);
  };

  const synced = connection ? whoopSyncedLabel(connection) : '';
  const status = connection ? synced.charAt(0).toUpperCase() + synced.slice(1) : undefined;

  return (
    <Section title="WHOOP">
      <Label style={{ overflow: 'hidden' }}>
        {connection ? (
          // The status alone: Sync now and Disconnect are the rows under it.
          <>
            <Row title="Connected" detail={status} />
            <Hairline />
            <Row title={action === 'sync' ? 'Syncing…' : 'Sync now'} disabled={action !== null} onPress={() => void sync()} />
            <Hairline />
            <Row title="Disconnect" destructive disabled={action !== null} onPress={() => void disconnect()} />
          </>
        ) : (
          <Row
            title={action === 'connect' ? 'Connecting…' : 'Connect WHOOP'}
            chevron={action === null}
            disabled={action !== null}
            onPress={() => void connect()}
          />
        )}
      </Label>
      <FormNote alert={message?.alert}>
        {message?.text ?? 'Workouts from WHOOP show in History and sync each time you open the app.'}
      </FormNote>
    </Section>
  );
}

function Health() {
  const enabled = useHealthStore((state) => state.enabled);
  const busy = useHealthStore((state) => state.busy);
  const message = useHealthStore((state) => state.message);
  // How a sync ended, not one left from an earlier visit; errors announce themselves (FormNote).
  const [earlier] = useState(message);
  useAnnounce(message && message !== earlier && !message.alert ? message.text : null);

  const toggle = (next: boolean) => {
    if (next) {
      void connectOrSyncHealth().then((ok) => (ok ? haptics.success() : haptics.error()));
    } else {
      stopHealthSync();
    }
  };

  return (
    <Section title="Apple Health">
      <Label>
        <ToggleRow list label="Weight from Apple Health" value={enabled} disabled={busy} onChange={toggle} />
        {enabled ? (
          <>
            <Hairline />
            <Row
              title={busy ? 'Syncing…' : 'Sync now'}
              disabled={busy}
              onPress={() => void connectOrSyncHealth().then((ok) => (ok ? haptics.success() : haptics.error()))}
            />
          </>
        ) : null}
      </Label>
      <FormNote alert={message?.alert}>
        {message?.text ??
          'Imports body-weight readings, including those from smart scales. Turning it off keeps what was imported.'}
      </FormNote>
    </Section>
  );
}
