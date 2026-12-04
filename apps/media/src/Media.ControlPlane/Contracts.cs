using System.Text.Json.Serialization;

namespace Media.ControlPlane;

public sealed record ObjectReference(string StorageLocationId, string FileKey);

public sealed record UploadClaim(
    Guid AttemptId,
    int AttemptVersion,
    ObjectReference Object,
    long Length,
    string Sha256,
    string? Purpose = null);

public sealed record UploadReceipt(Guid AttemptId, long Length, string Sha256, string ContentType);

public sealed record ReadDecision(ObjectReference Object, long Length, string ContentType);

public sealed record InspectionLease(
    Guid JobId,
    Guid AttemptId,
    ObjectReference Object,
    ObjectReference PreviewObject,
    long Length,
    string Sha256,
    string? TraceId = null);

public sealed record InspectionResult(
    Guid AttemptId,
    string Outcome,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? Length = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Sha256 = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ContentType = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ObjectReference? PreviewObject = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? PreviewLength = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? PreviewSha256 = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? PreviewContentType = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ExtractedText = null);

public sealed record MediaErasureLease(Guid AssetId, Guid AttemptId, IReadOnlyList<ObjectReference> Objects);
