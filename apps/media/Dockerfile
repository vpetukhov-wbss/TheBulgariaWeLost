FROM mcr.microsoft.com/dotnet/sdk:10.0 AS speech
RUN apt-get update \
    && apt-get install --yes --no-install-recommends cmake g++ git make \
    && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 --branch v1.9.6 https://github.com/ggml-org/whisper.cpp.git /src/whisper \
    && test "$(git -C /src/whisper rev-parse HEAD)" = 96ec4d9823e9d0211944172da35f9f29134af990 \
    && cmake -S /src/whisper -B /src/whisper/build -DCMAKE_BUILD_TYPE=Release \
        -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DWHISPER_BUILD_TESTS=OFF \
    && cmake --build /src/whisper/build --config Release --target whisper-cli --parallel 2

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build

WORKDIR /src/apps/media
COPY apps/media/ ./
RUN dotnet restore Media.slnx --locked-mode
RUN dotnet publish src/Media.Api/Media.Api.csproj --configuration Release --no-restore --output /app/publish

FROM mcr.microsoft.com/dotnet/aspnet:10.0
RUN apt-get update \
    && apt-get install --yes --no-install-recommends curl ffmpeg poppler-utils tesseract-ocr tesseract-ocr-bul tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=build /app/publish ./
COPY --from=speech /src/whisper/build/bin/whisper-cli /usr/local/bin/whisper-cli
COPY --from=speech /src/whisper/LICENSE /usr/local/share/licenses/whisper.cpp/LICENSE

EXPOSE 8080
ENTRYPOINT ["dotnet", "Media.Api.dll"]
