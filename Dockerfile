FROM node:20-alpine as builder

# Create the working directory
RUN mkdir /var/server

# Change the working directory to /var/server
WORKDIR /var/server

# Copy the source code to /var/server directory
COPY ./ ./

# Install dependencies and prune unnecessary files
RUN npm install && \
    wget https://gobinaries.com/tj/node-prune --output-document - | /bin/sh && \
    node-prune

FROM node:20-alpine as BaseImage

RUN mkdir /var/server

COPY --from=builder /var/server /var/server
WORKDIR /var/server

# Set the CMD to your handler
CMD [ "node", "./app/server.js" ]
