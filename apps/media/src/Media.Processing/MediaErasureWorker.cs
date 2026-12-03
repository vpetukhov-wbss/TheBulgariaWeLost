using Media.ControlPlane;
using Media.Storage;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Media.Processing;

internal sealed class MediaErasureWorker(
    IServiceScopeFactory scopes, ILogger<MediaErasureWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(5));
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await EraseNextAsync(stoppingToken);
            }
            catch (Exception exception) when (exception is ControlPlaneException or StorageFailure
                or IOException || exception is OperationCanceledException && !stoppingToken.IsCancellationRequested)
            {
                logger.LogWarning("Media erasure can be retried after the current lease expires.");
            }
        }
    }

    private async Task EraseNextAsync(CancellationToken stoppingToken)
    {
        await using var scope = scopes.CreateAsyncScope();
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(60));
        var control = scope.ServiceProvider.GetRequiredService<MediaControlClient>();
        var lease = await control.LeaseErasureAsync(timeout.Token);
        if (lease is null) return;

        if (lease.AssetId == Guid.Empty || lease.AttemptId == Guid.Empty ||
            lease.Objects is not { Count: >= 1 and <= 3 })
            throw new StorageFailure();

        var storage = scope.ServiceProvider.GetRequiredService<IObjectStorage>();
        foreach (var target in lease.Objects)
        {
            if (string.IsNullOrEmpty(target.StorageLocationId) || !storage.HasLocation(target.StorageLocationId) ||
                !StorageModule.IsFileKey(target.FileKey))
                throw new StorageFailure();
            await storage.DeleteAsync(target.StorageLocationId, target.FileKey, timeout.Token);
        }

        await control.CompleteErasureAsync(lease.AssetId, lease.AttemptId, timeout.Token);
    }
}
