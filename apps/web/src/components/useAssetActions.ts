import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { toast } from 'sonner'
import { assignAssetFn } from '@/fns/assets'

type Action = { assetId: string; appId: string | null }

/**
 * Linking and unlinking assets, each saying in a toast how it went. Linking fetches
 * the asset's history in the background, so the numbers follow a little later.
 */
export function useAssetActions() {
  const queryClient = useQueryClient()
  const assign = useServerFn(assignAssetFn)

  const mutation = useMutation({
    mutationFn: (action: Action) => assign({ data: action }),
    onSuccess: async (result, action) => {
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success(noticeFor(action))
      // The apps, the assets and every chart can change with a link.
      await queryClient.invalidateQueries()
    },
    onError: () => toast.error('Could not save that. Try again.'),
  })

  return {
    assign: (assetId: string, appId: string | null) => mutation.mutate({ assetId, appId }),
    pending: mutation.isPending,
  }
}

export type AssetActions = ReturnType<typeof useAssetActions>

function noticeFor(action: Action): string {
  if (action.appId === null) return 'Removed from the app. You can add it again any time.'
  if (action.appId === 'new') return 'App added. Its history is being fetched; the charts fill in within a few minutes.'
  return 'Linked. Its history is being fetched; the charts fill in within a few minutes.'
}
